/**
 * Ekstern-flyt-kaller for behandlingssteg med Flyt_url.
 *
 * Payload til PA-flyten:
 *   {
 *     skjema: { ... hele skjemaData ... },
 *     steg: 2,                           // stegnummer denne PA-flyten håndterer
 *     stegnavn: "Godkjenning",
 *     beslutningsvalg: [{Nummer,Tekst,Handling}...],  // valg PA kan bruke i callback
 *     callbackUrl: "https://.../api/skjemaer/{type}/{id}/beslutning"
 *   }
 *
 * PA-flyten fullfører steget ved å POSTe til callbackUrl med:
 *   Header: x-flow-key: <FLOW_CALLBACK_KEY>
 *   Body:   { steg: 2, beslutning: 1, kommentar?: "..." }
 *
 * Fire-and-forget: kallet blokkerer ikke innsending/aktivering. Feil logges
 * men avbryter ikke andre aktive steg. Duplikate callbacks er trygge —
 * beslutning-endpoint returnerer 409 hvis steget allerede er fullført.
 */

// varslingAv deles med flyt-kaller: samme bryter, ett sted. flyt-kaller har
// ingen toppnivaa-require selv, saa fila kan fortsatt lastes uten node_modules.
const { varslingAv, flytHeadere } = require('./flyt-kaller');

function utledSwaBaseUrl() {
    const fra = String(process.env.SWA_URL || '').trim();
    if (fra) return fra.replace(/\/$/, '');
    return '';
}

/**
 * Utfallet under Administrasjon → Hendelser, ikke bare i Function App-loggen.
 * Til 03.12.2026 var «flyten kalles ikke» umulig å feilsøke for den som satte
 * den opp: avvisningen fra Power Automate sto bare i en logg skjemaeieren
 * ikke ser. URL-en står IKKE i hendelsen — signaturen i den er legitimasjon.
 */
function loggUtfall(skjema, steg, utfall, melding, deps) {
    try {
        const hendelser = deps.hendelser || require('./hendelser-storage');
        return Promise.resolve(hendelser.logg({
            Type: utfall === 'ok' ? 'flyt.steg.kalt' : 'flyt.steg.feil',
            Aktor: 'system',
            ObjektType: 'skjema',
            ObjektId: String(skjema?.Skjema_id || ''),
            Melding: utfall === 'ok'
                ? `Stegflyten for steg ${steg?.Steg} ble kalt`
                : `Stegflyten for steg ${steg?.Steg} feilet: ${melding}`,
            Detaljer: { skjematypeId: skjema?.Skjematype_id, steg: Number(steg?.Steg) || null, utfall, melding: melding || '' }
        })).catch(() => {});
    } catch (_) {
        return Promise.resolve();
    }
}

async function kallEksternFlyt(url, skjema, steg, log = () => {}, deps = {}) {
    if (!url) return { status: 'hoppet-over', melding: 'Ingen URL' };
    if (varslingAv()) {
        log(`ekstern-flyt DRY-RUN: url=${url} skjema_id=${skjema?.Skjema_id} steg=${steg?.Steg}`);
        return { status: 'deaktivert' };
    }
    // Bygg callback-URL så PA-flyten kan sette Beslutning uten å konstruere URLen
    const swa = utledSwaBaseUrl();
    const callbackUrl = swa && skjema?.Skjematype_id && skjema?.Skjema_id
        ? `${swa}/api/skjemaer/${encodeURIComponent(skjema.Skjematype_id)}/${encodeURIComponent(skjema.Skjema_id)}/beslutning`
        : '';
    const payload = {
        skjema,
        steg: Number(steg?.Steg) || null,
        stegnavn: steg?.Stegnavn || '',
        beslutningsvalg: Array.isArray(steg?.Beslutningsvalg) ? steg.Beslutningsvalg : [],
        callbackUrl
    };
    try {
        const respons = await fetch(url, {
            method: 'POST',
            // Gikk utenom `flytHeadere()` til 16.10.2026, og sendte derfor
            // verken `x-flow-key` eller `Authorization`. En kopi av «hvordan
            // ser et flyt-kall ut» som manglet begge sperrene de andre har.
            headers: await flytHeadere(url),
            body: JSON.stringify(payload)
        });
        if (!respons.ok) {
            const tekst = await respons.text().catch(() => '');
            log(`ekstern-flyt FEIL: HTTP ${respons.status} — ${tekst.slice(0, 300)}`);
            const melding = `HTTP ${respons.status}: ${tekst.slice(0, 300)}`;
            await loggUtfall(skjema, steg, 'feil', melding, deps);
            return { status: 'feil', melding };
        }
        const data = await respons.json().catch(() => ({}));
        log(`ekstern-flyt OK: skjema_id=${skjema?.Skjema_id} steg=${payload.steg}`);
        await loggUtfall(skjema, steg, 'ok', '', deps);
        return { status: 'ok', respons: data };
    } catch (e) {
        log(`ekstern-flyt EXCEPTION: ${e.message}`);
        await loggUtfall(skjema, steg, 'feil', e.message, deps);
        return { status: 'feil', melding: e.message };
    }
}

module.exports = { kallEksternFlyt };
