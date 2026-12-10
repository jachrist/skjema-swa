/**
 * Rolle-endepunkter.
 *
 *   GET  /api/roller/grupper                  — liste distinkte (Rolle, Omfang) med antall
 *   GET  /api/roller/innehavere?rolle=X       — hentInnehavere for en rolle-streng
 *   GET  /api/roller/mine                     — rollene innloggede eier (rolleeier)
 *   POST /api/roller/leggtil                  — admin eller rolleeier: legg til innehaver
 *   POST /api/roller/fjern                    — admin eller rolleeier: fjern innehaver
 *   POST /api/roller/slett                    — admin; rolleeier bare ett omfang
 *   POST /api/roller/import                   — admin, eller rolleeier for egne roller
 *   POST /api/roller/omdop                    — admin: nytt navn eller omfang
 *
 * Alle innloggede kan lese. Admin kan endre alt. En rolleeier
 * (`Rolleeier(Rollenavn)`, lib/rolleeier.js) kan endre rollene hen eier —
 * og ALLE skrivende ruter spør `rolleeier.forvalterSom`, ikke erAdmin alene.
 */
const { app } = require('@azure/functions');
const { formatStorrelse } = require('../lib/storrelse');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const rollerStorage = require('../lib/roller-storage');
const rolleImport = require('../lib/rolle-import');
const { kjorOmdoping } = require('../lib/rolle-omdoping-kjoring');
const hendelser = require('../lib/hendelser-storage');
const rolleeier = require('../lib/rolleeier');

/** Svaret når innloggede verken er admin eller eier av rollen. */
function ikkeForvalter(rolle) {
    return { status: 403, jsonBody: { status: 'avvist', melding: `Du er ikke admin eller eier av rollen «${rolle || '(ingen)'}»` } };
}

const MAKS_IMPORTFIL = 5 * 1024 * 1024;

app.http('rollerGrupper', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'roller/grupper',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            return { jsonBody: await rollerStorage.hentAlleGrupper() };
        } catch (e) {
            context.log('roller/grupper FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('rollerInnehavere', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'roller/innehavere',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const rolle = request.query.get('rolle');
            if (!rolle) return { status: 400, jsonBody: { status: 'feil', melding: 'rolle-param mangler' } };
            return { jsonBody: await rollerStorage.hentInnehavere(rolle) };
        } catch (e) {
            context.log('roller/innehavere FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * GET /api/roller/mine — rollene innloggede eier, for siden rolleforvaltning.html.
 *
 *   ?kort=true  bare navnene (knappen på forsiden spør slik, og skal være billig)
 *
 * Ellers, per rolle: omfangene med innehavere, Team-koblingene, og hvor rollen
 * brukes. Å legge til en innehaver gir tilgang alle steder rollen står, så
 * eieren skal se det før hen gjør det.
 *
 * Admin får bare rollene hen selv er eier av, som alle andre: siden er for
 * eiere. Admin forvalter alt i adminportalen.
 */
app.http('rollerMine', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'roller/mine',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const eide = await rolleeier.eideRoller(upn);
            if (request.query.get('kort') === 'true' || eide.length === 0) {
                return { jsonBody: { status: 'ok', roller: eide.map(r => ({ Rolle: r })) } };
            }
            return { jsonBody: { status: 'ok', roller: await rolleeier.beskrivRoller(eide) } };
        } catch (e) {
            context.log('roller/mine FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('rollerLeggTil', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/leggtil',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const body = await request.json();
            const som = await rolleeier.forvalterSom(request, body?.Rolle);
            if (!som) return ikkeForvalter(body?.Rolle);
            // En eier skriver alltid en manuell rad: `Kilde` avgjør hva
            // importen kan fjerne igjen, og skal ikke settes fra nettleseren.
            await rollerStorage.leggTilInnehaver(som === 'admin' ? body : { ...body, Kilde: 'manuell' });
            context.log(`roller: ${upn} la til ${body.UPN} som ${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`);
            hendelser.logg({
                Type: 'rolle.leggtil', Aktor: upn,
                ObjektType: 'rolle', ObjektId: `${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`,
                Melding: `La til ${body.UPN} i ${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`,
                Detaljer: { rolle: body.Rolle, omfang: body.Omfang || '', upn: body.UPN, somEier: som === 'eier' }
            });
            return { jsonBody: { status: 'ok' } };
        } catch (e) {
            context.log('roller/leggtil FEIL:', e.message);
            return { status: 400, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('rollerSeed', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/seed',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        if (!erAdmin(request)) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin-tilgang' } };
        try {
            // Legger inn eksempler med admin sin UPN som innehaver — enkelt for demo
            const eksempler = [
                { Rolle: 'Emneansvarlig', Omfang: 'CBU2501', UPN: upn, FN: 'Test', EN: 'Innehaver' },
                { Rolle: 'Emneansvarlig', Omfang: 'CBU2502', UPN: upn, FN: 'Test', EN: 'Innehaver' },
                { Rolle: 'Sjef',           Omfang: 'Befalsskolen', UPN: upn, FN: 'Test', EN: 'Innehaver' },
                { Rolle: 'Administrativ godkjenner', Omfang: 'Fagstab', UPN: upn, FN: 'Test', EN: 'Innehaver' },
                { Rolle: 'Kvalitetsmedarbeider', Omfang: 'Kvalitetsarbeid', UPN: upn, FN: 'Test', EN: 'Innehaver' }
            ];
            for (const e of eksempler) await rollerStorage.leggTilInnehaver({ ...e, Kilde: 'seed' });
            context.log(`roller/seed: ${upn} seedet ${eksempler.length} eksempelroller`);
            return { jsonBody: { status: 'ok', antall: eksempler.length } };
        } catch (e) {
            context.log('roller/seed FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('rollerFjern', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/fjern',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const body = await request.json();
            const som = await rolleeier.forvalterSom(request, body?.Rolle);
            if (!som) return ikkeForvalter(body?.Rolle);
            const slettet = await rollerStorage.fjernInnehaver(body);
            if (!slettet) return { status: 404, jsonBody: { status: 'feil', melding: 'Fant ikke innehaver' } };
            context.log(`roller: ${upn} fjernet ${body.UPN} fra ${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`);
            hendelser.logg({
                Type: 'rolle.fjern', Aktor: upn,
                ObjektType: 'rolle', ObjektId: `${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`,
                Melding: `Fjernet ${body.UPN} fra ${body.Rolle}${body.Omfang ? '(' + body.Omfang + ')' : ''}`,
                Detaljer: { rolle: body.Rolle, omfang: body.Omfang || '', upn: body.UPN, somEier: som === 'eier' }
            });
            return { jsonBody: { status: 'ok' } };
        } catch (e) {
            context.log('roller/fjern FEIL:', e.message);
            return { status: 400, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/roller/slett — slett en hel rolle, ikke bare én innehaver.
 *
 * Body: { Rolle, Omfang }
 *   Omfang satt      → sletter rollen for det omfanget
 *   Omfang utelatt   → sletter rollen for ALLE omfang
 *
 * Å fjerne innehaverne én for én etterlater en tom rolle som fortsatt vises i
 * lista og kan velges i skjemadefinisjoner. Da tør ingen rydde, og lista
 * vokser med roller som ikke finnes lenger.
 *
 * Antallet slettede rader returneres, og logges som hendelse. Rollen finnes
 * bare gjennom radene sine, så dette er ikke gjenopprettelig uten backup —
 * derfor er sletting på tvers av omfang noe kalleren må be om eksplisitt.
 */
app.http('rollerSlett', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/slett',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const body = await request.json();
            const rolle = String(body?.Rolle || '').trim();
            if (!rolle) return { status: 400, jsonBody: { status: 'feil', melding: 'Rolle mangler' } };
            const som = await rolleeier.forvalterSom(request, rolle);
            if (!som) return ikkeForvalter(rolle);

            // null betyr «alle omfang». Tom streng er et gyldig omfang i seg
            // selv — rollen som gjelder uten avgrensning — så de to må skilles.
            const omfang = (body.Omfang === undefined || body.Omfang === null)
                ? null : String(body.Omfang);
            // En hel rolle slettes bare av admin (valgt 10.12.2026). En eier
            // sletter ett omfang om gangen.
            if (omfang === null && som !== 'admin') {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Bare admin kan slette en hel rolle. Slett ett omfang om gangen.' } };
            }

            const res = await rollerStorage.slettRolle({ Rolle: rolle, Omfang: omfang });
            if (res.slettet === 0) return { status: 404, jsonBody: { status: 'feil', melding: 'Fant ingen innehavere å slette' } };

            const merkelapp = omfang === null ? rolle : `${rolle}${omfang ? '(' + omfang + ')' : ''}`;
            context.log(`roller: ${upn} slettet rollen ${merkelapp} (${res.slettet} rader)`);
            hendelser.logg({
                Type: 'rolle.slett', Aktor: upn,
                ObjektType: 'rolle', ObjektId: merkelapp,
                Melding: `Slettet rollen ${merkelapp} med ${res.slettet} innehaver${res.slettet === 1 ? '' : 'e'}`,
                Detaljer: { rolle, omfang: omfang === null ? '(alle)' : omfang, antall: res.slettet, somEier: som === 'eier' }
            });
            return { jsonBody: { status: 'ok', slettet: res.slettet } };
        } catch (e) {
            context.log('roller/slett FEIL:', e.message);
            return { status: 400, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/roller/omdop — gi en rolle nytt navn, eller en rollegruppe nytt
 * omfang. Reglene står i lib/rolle-omdoping.js, rekkefølgen i
 * lib/rolle-omdoping-kjoring.js.
 *
 * Body: { type: 'navn', fra, til } eller { type: 'omfang', rolle, fra, til },
 * og `bekreft: true` for å skrive. Uten `bekreft` er kallet en
 * forhåndsvisning: alt leses, planen regnes ut, ingenting skrives. Samme
 * mønster som importen — det admin fikk se, er det som skjer.
 */
app.http('rollerOmdop', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/omdop',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        if (!erAdmin(request)) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin-tilgang' } };
        try {
            const body = await request.json().catch(() => ({}));
            const utfor = body?.bekreft === true;
            const plan = await kjorOmdoping(body, { utfor, log: (m) => context.log(m) });
            if (plan.status === 'ugyldig') return { status: 400, jsonBody: { status: 'feil', melding: plan.melding } };

            if (utfor) {
                const { op } = plan;
                const beskrivelse = op.type === 'navn'
                    ? `Rollen «${op.fra}» heter nå «${op.til}»`
                    : `«${op.rolle}(${op.fra})» heter nå «${op.rolle}(${op.til})»`;
                context.log(`roller/omdop: ${upn}: ${beskrivelse}`);
                hendelser.logg({
                    Type: 'rolle.omdop', Aktor: upn,
                    ObjektType: 'rolle', ObjektId: op.type === 'navn' ? op.fra : `${op.rolle}(${op.fra})`,
                    Melding: beskrivelse,
                    Detaljer: {
                        op,
                        medlemskap: plan.medlemskap.flyttes,
                        grupper: plan.grupper.flyttes,
                        skjematyper: plan.skjematyper.length,
                        rapporter: plan.rapporter.length,
                        saker: plan.saker.underBehandling + plan.saker.avsluttet,
                        sakerIkkeLest: plan.saker.ikkeLest.length
                    }
                });
            }
            return { jsonBody: { status: 'ok', ...plan } };
        } catch (e) {
            context.log('roller/omdop FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/roller/import — multipart med `fil` og valgfritt `bekreft=true`.
 *
 * Uten `bekreft` er kallet en tørrkjøring: fila leses og planen regnes ut, men
 * ingenting skrives. Med `bekreft` kjøres nøyaktig samme kode og planen
 * utføres — så det admin fikk se er det som skjer.
 *
 * Importen eier bare rader med Kilde='import', og bare i de (Rolle, Omfang)-
 * gruppene fila nevner. Manuelt innlagte innehavere står urørt, også når de er
 * med i fila, og roller fila ikke nevner røres ikke i det hele tatt.
 */
app.http('rollerImport', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller/import',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        // Admin importerer alt. En rolleeier importerer bare når HVER rad i
        // fila gjelder en rolle hen eier — sjekket under, før noe planlegges.
        const admin = erAdmin(request);
        const eide = admin ? null : await rolleeier.eideRoller(upn);
        if (!admin && eide.length === 0) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin eller rolleeier' } };
        }

        try {
            const formData = await request.formData();
            const fil = formData.get('fil');
            if (!fil || typeof fil === 'string') {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Ingen fil sendt (må hete "fil")' } };
            }
            const bekreft = String(formData.get('bekreft') || '') === 'true';

            const buffer = Buffer.from(await fil.arrayBuffer());
            if (buffer.length > MAKS_IMPORTFIL) {
                return { status: 413, jsonBody: { status: 'feil', melding: `For stor fil (maks ${formatStorrelse(MAKS_IMPORTFIL)})` } };
            }

            const { rader, feil } = rolleImport.lesFil(buffer, fil.name);
            if (rader.length === 0) {
                return {
                    status: 400,
                    jsonBody: {
                        status: 'feil',
                        melding: feil[0]?.melding || 'Fant ingen gyldige rader i fila',
                        feil
                    }
                };
            }

            if (!admin) {
                const utenfor = rolleeier.utenforEierskap(rader, eide);
                if (utenfor.length) {
                    const roller = [...new Set(utenfor.map(r => r.Rolle))];
                    return { status: 403, jsonBody: {
                        status: 'avvist',
                        melding: `Fila har ${utenfor.length} rad(er) for roller du ikke eier: ${roller.join(', ')}. Ingenting er importert.`,
                        roller
                    } };
                }
            }

            // For en eier: bare radene i egne roller. lagPlan rører uansett
            // bare gruppene fila nevner, men da kan den heller ikke se andre.
            const alle = await rollerStorage.hentAlle();
            const eksisterende = admin ? alle : alle.filter(r => eide.includes(r.Rolle));
            const plan = rolleImport.lagPlan(rader, eksisterende);

            const sammendrag = {
                lest: rader.length,
                leggTil: plan.leggTil.length,
                oppdater: plan.oppdater.length,
                fjern: plan.fjern.length,
                uendret: plan.uendret.length,
                manuelle: plan.manuelle.length,
                ugyldige: feil.length,
                // Hvor langt importen rekker. Uten dette tallet er «fjerner 22»
                // umulig å vurdere: det sier ingenting om HVA den har lov til
                // å røre.
                grupper: plan.grupper.length
            };

            if (!bekreft) {
                return {
                    jsonBody: {
                        status: 'forhandsvisning', filnavn: fil.name, sammendrag, feil,
                        // Hele lista, ikke et utdrag: dette er området importen
                        // eier, og det skal admin kunne lese i sin helhet før
                        // hen bekrefter.
                        grupper: plan.grupper,
                        // Nok til å se hva som skjer, uten å sende hele lista.
                        eksempler: {
                            leggTil: plan.leggTil.slice(0, 25),
                            oppdater: plan.oppdater.slice(0, 25),
                            fjern: plan.fjern.slice(0, 25),
                            manuelle: plan.manuelle.slice(0, 25)
                        }
                    }
                };
            }

            const resultat = await rollerStorage.utforBatch({
                skriv: [...plan.leggTil, ...plan.oppdater].map(r => ({ ...r, Kilde: 'import' })),
                slett: plan.fjern
            });

            context.log(`roller/import: ${upn} importerte "${fil.name}" — ${JSON.stringify(sammendrag)}`);
            hendelser.logg({
                Type: 'rolle.import', Aktor: upn,
                ObjektType: 'rolle', ObjektId: fil.name,
                Melding: `Importerte roller fra "${fil.name}": ${sammendrag.leggTil} lagt til, `
                    + `${sammendrag.oppdater} oppdatert, ${sammendrag.fjern} fjernet`,
                Detaljer: { sammendrag, transaksjoner: resultat.transaksjoner, feil: feil.slice(0, 50), somEier: !admin }
            });

            return { jsonBody: { status: 'ok', filnavn: fil.name, sammendrag, feil, ...resultat } };
        } catch (e) {
            context.log('roller/import FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});
