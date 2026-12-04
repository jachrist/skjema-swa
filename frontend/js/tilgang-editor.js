/**
 * Tilgang-editor — gjenbrukbar chip-basert widget for tilgangsstrukturer
 * {Personer, Roller, Team}. Brukes for Publikum, Eiere og Behandlere.
 *
 * Bruk:
 *   const editor = byggTilgangEditor(container, verdi, {
 *       kompakt: false,           // true = mindre padding, mindre tekst
 *       onEndring: (ny) => { data.Publikum = ny; },
 *       rolleGrupper: [...],      // fra /api/roller/grupper (cachet)
 *       feltReferanser: [...]     // {ref, tekst} — slår på dynamisk rolle
 *   });
 *
 * Personer: fritt-tekst chip-liste (e-postadresser)
 * Roller:   dropdown fra rolleGrupper + chip-liste (format: "Rolle" eller "Rolle(Omfang)")
 * Team:     fritt-tekst chip-liste (kommer med Graph API — foreløpig manuell tekst)
 *
 * Dynamisk rolle: er `feltReferanser` satt (kun meningsfullt for behandlingssteg),
 * kan omfanget hentes fra et svar i skjemaet — "Klassesjef({2-01})". Referansen
 * løses opp ved innsending, se api/src/lib/dynamisk-rolle.js.
 *
 * Feltperson: samme `feltReferanser` gir også en personoppføring som er en ren
 * referanse — "{2-01}" — der adressen hentes fra innsenderens eget svar. Hele
 * oppføringen må være referansen, og feltet må være av typen E-post; se
 * api/src/lib/feltperson.js for hvorfor. Entringene trenger da også `type`.
 */

/**
 * Felttypene som kan brukes som mottaker.
 *
 * Holdt lik `GYLDIGE_FELTTYPER` i api/src/lib/feltperson.js — det er den som
 * faktisk avgjør ved innsending. `frontend/test/feltperson-ui.test.js` leser
 * begge listene og krever at de er like, så velgeren ikke kan tilby noe
 * ekspansjonen avviser.
 */
export const FELTPERSON_TYPER = ['E-post'];

/**
 * Datakildene som gir e-post/UPN som `Verdi`.
 *
 * Tvilling til `PERSON_DATAKILDER` i api/src/lib/feltperson.js — den avgjør
 * ved innsending. `frontend/test/feltperson-ui.test.js` leser begge og krever
 * at de er like.
 */
export const FELTPERSON_DATAKILDER = ['Personer', 'Studenter', 'Ansatte'];

/**
 * Datakilden til et felt. Tvilling til `datakildenTil` i feltperson.js.
 *
 * Editoren ser skjematypen, der `FasteData` er intakt — enten som objekt
 * eller som den eldre pipe-formen. Merket `FasteData_kilde` er med for at de
 * to tvillingene skal svare likt på ALLE formene; testen kjører begge mot de
 * samme tilfellene.
 */
export function datakildenTil(felt) {
    const fd = felt && felt.fasteData !== undefined ? felt.fasteData : (felt && felt.FasteData);
    if (fd && typeof fd === 'object' && !Array.isArray(fd)) {
        return String(fd.Datakilde || '').trim();
    }
    if (typeof fd === 'string' && fd.trim()) {
        return String(fd).split('|')[0].trim();
    }
    return String((felt && felt.FasteData_kilde) || '').trim();
}

/** Kan feltet brukes som mottaker? Tvilling til `erPersonfelt`. */
export function erPersonfelt(felt) {
    const type = String((felt && (felt.type ?? felt.Type)) || '');
    if (FELTPERSON_TYPER.includes(type)) return true;
    return FLERVALGSTYPER.includes(type) && FELTPERSON_DATAKILDER.includes(datakildenTil(felt));
}

/** Samme sett som FLERVALGSTYPER i api/src/lib/placeholder.js. */
export const FLERVALGSTYPER = ['Flervalg-dropdown', 'Flervalg-knapper'];

let _rolleGrupperCache = null;
let _teamNavnCache = null;

export async function hentRolleGrupper(api) {
    if (_rolleGrupperCache) return _rolleGrupperCache;
    try {
        _rolleGrupperCache = await api.get('/api/roller/grupper');
    } catch (_) {
        _rolleGrupperCache = [];
    }
    return _rolleGrupperCache;
}

export async function hentTeamNavn(api) {
    if (_teamNavnCache) return _teamNavnCache;
    try {
        _teamNavnCache = await api.get('/api/cache/teammedlemskap/team-navn');
    } catch (_) {
        _teamNavnCache = [];
    }
    return _teamNavnCache;
}

/**
 * Innehaverne i en rolle — for visning i editoren.
 *
 * Egen cache per rollestreng, fordi en skjematype kan ha mange
 * tilgang-editorer (Publikum, Eiere og én per behandlingssteg) som peker på de
 * samme rollene. Uten den ble det ett kall per editor per rolle.
 *
 * `null` betyr «vet ikke» — ingen api-klient, eller oppslaget feilet. Det er
 * ikke det samme som en tom liste, og skal ikke vises som «ingen innehavere».
 */
const _innehaverCache = new Map();

export async function hentInnehavere(api, rolleStreng) {
    if (!api || !rolleStreng) return null;
    if (_innehaverCache.has(rolleStreng)) return _innehaverCache.get(rolleStreng);
    let svar = null;
    try {
        svar = await api.get(`/api/roller/innehavere?rolle=${encodeURIComponent(rolleStreng)}`);
        if (!Array.isArray(svar)) svar = null;
    } catch (_) {
        svar = null;
    }
    _innehaverCache.set(rolleStreng, svar);
    return svar;
}

/**
 * En dynamisk rolle får omfanget sitt fra et svar i skjemaet —
 * «Klassesjef({2-01})». Hvem som havner der avgjøres først ved innsending, så
 * et oppslag nå ville enten gitt tomt eller — verre — feil navn.
 */
export function erDynamiskRolle(rolleStreng) {
    return /\{[^}]+\}/.test(String(rolleStreng || ''));
}

/** Navn å vise for en innehaver. Faller tilbake til e-posten. */
export function innehaverNavn(i) {
    const navn = [i?.EN, i?.FN].filter(Boolean).join(', ') || (i?.Navn || '');
    return navn || String(i?.EP || i?.UPN || '').trim();
}

export function invaliderInnehaverCache() { _innehaverCache.clear(); }

export function invaliderRolleCache() { _rolleGrupperCache = null; }
export function invaliderTeamCache() { _teamNavnCache = null; }

export function byggTilgangEditor(container, verdi, options = {}) {
    const kompakt = options.kompakt === true;
    const onEndring = options.onEndring || (() => {});
    const rolleGrupper = options.rolleGrupper || [];
    const teamNavn = options.teamNavn || [];
    const feltReferanser = options.feltReferanser || [];
    const api = options.api || null; // brukes for Søk eksternt-flyten
    // visAlleTilgang: true → viser en 'Åpen for alle innloggede'-checkbox
    // øverst som overstyrer person/rolle/team-sjekker. Kun meningsfull for
    // Publikum-tilgang (ellers ville alle blitt eiere/behandlere).
    const visAlleTilgang = options.visAlleTilgang === true;
    // visTeam: false → skjul Team-seksjonen. Brukes av varslingsmottakere, hvor
    // teamoppslag ikke gir e-postadresser — en velger som ikke virker er verre
    // enn ingen velger.
    const visTeam = options.visTeam !== false;

    // Kloningsstate — muter aldri innkommende
    let state = normaliserVerdi(verdi);

    function normaliserVerdi(v) {
        return {
            Personer: Array.isArray(v?.Personer) ? [...v.Personer].filter(Boolean) : [],
            Roller:   Array.isArray(v?.Roller)   ? [...v.Roller].filter(Boolean)   : [],
            Team:     Array.isArray(v?.Team)     ? [...v.Team].filter(Boolean)     : [],
            AlleTilgang: v?.AlleTilgang === true
        };
    }

    /** Er personoppføringen en feltreferanse? Samme regel som feltperson.js. */
    function erFeltperson(p) {
        return /^\s*\{[^{}]+\}\s*$/.test(String(p || ''));
    }

    /**
     * "{2-01}" → «E-post fra «S1-F2: Din e-post»».
     *
     * Referansekoden vises ikke: den sier ingenting til den som satte opp
     * skjemaet, og det er nettopp forvekslingen mellom to felter denne
     * visningen skal hindre.
     */
    function personTilVisning(p) {
        const streng = String(p || '');
        if (!erFeltperson(streng)) return streng;
        const ref = streng.trim().slice(1, -1).trim();
        const felt = feltReferanser.find(f => f.ref === ref);
        return felt ? `E-post fra «${felt.tekst}»` : `E-post fra svar {${ref}}`;
    }

    function rolleTilVisning(r) {
        // "Emneansvarlig(CBU2501)" → "Emneansvarlig — CBU2501"
        const m = /^(.+?)\((.+)\)$/.exec(String(r || '').trim());
        if (!m) return String(r);
        const navn = m[1].trim();
        const omfang = m[2].trim();
        // Dynamisk omfang vises med feltets tekst, ikke referansekoden — det er
        // feltet redaktøren kjenner igjen.
        const ref = /^\{(.+)\}$/.exec(omfang);
        if (!ref) return `${navn} — ${omfang}`;
        const felt = feltReferanser.find(f => f.ref === ref[1]);
        return `${navn} — omfang fra ${felt ? `«${felt.tekst}»` : `svar {${ref[1]}}`}`;
    }

    function grupperTilRolleStreng(g) {
        return g.Omfang ? `${g.Rolle}(${g.Omfang})` : g.Rolle;
    }

    function ferdig() { onEndring({ ...state }); }

    function render() {
        container.innerHTML = '';
        container.className = 'tilgang-editor';
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display: flex; flex-direction: column; gap: 10px;';

        if (visAlleTilgang) {
            wrap.appendChild(byggAlleTilgangCheckbox());
        }

        const kroppen = document.createElement('div');
        kroppen.style.cssText = `display: flex; flex-direction: column; gap: 10px; ${state.AlleTilgang ? 'opacity: 0.4; pointer-events: none;' : ''}`;
        kroppen.appendChild(byggPersonerSeksjon());
        kroppen.appendChild(byggRollerSeksjon());
        if (visTeam) kroppen.appendChild(byggTeamSeksjon());
        wrap.appendChild(kroppen);

        container.appendChild(wrap);
    }

    function byggAlleTilgangCheckbox() {
        const box = document.createElement('label');
        box.style.cssText = `display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid ${state.AlleTilgang ? 'var(--accent)' : 'var(--border-color)'}; border-radius: 8px; background: ${state.AlleTilgang ? 'var(--accent-light)' : 'transparent'}; cursor: pointer; font-size: ${kompakt ? '12px' : '13px'};`;
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.checked = state.AlleTilgang;
        inp.addEventListener('change', () => {
            state.AlleTilgang = inp.checked;
            ferdig();
            render();
        });
        const tekst = document.createElement('span');
        tekst.innerHTML = '<strong>Åpen for alle innloggede</strong> <span style="color: var(--text-secondary);">— overstyrer Personer/Roller/Team</span>';
        box.appendChild(inp);
        box.appendChild(tekst);
        return box;
    }

    // ==================== Personer ====================
    function byggPersonerSeksjon() {
        const sek = seksjon('Personer', feltReferanser.length > 0
            ? '(e-postadresser — eller hentet fra et E-post-felt i skjemaet)'
            : '(e-postadresser)');
        sek.appendChild(byggChipListe('Personer', state.Personer, (verdi) => {
            const trimmet = String(verdi || '').trim().toLowerCase();
            if (!trimmet || state.Personer.includes(trimmet)) return false;
            state.Personer.push(trimmet);
            ferdig();
            return true;
        }, 'ola@example.no', { visning: personTilVisning }));
        if (feltReferanser.length > 0) sek.appendChild(byggFeltperson());
        return sek;
    }

    /**
     * «Hent adressen fra et felt» — velgeren for feltperson.
     *
     * Egen kontroll og ikke fritekst i chip-lista: "{2-01}" skrevet for hånd
     * er lett å bomme på, og en referanse som peker feil gir ingen mottaker
     * uten at noe sier fra før skjemaet er sendt inn.
     *
     * To slags felter listes, og ingen tredje: E-post-felter, og
     * flervalgsfelter som henter valgene fra en persondatakilde
     * (`Personer`, `Studenter`). Begge gir en adresse som ikke er skrevet for
     * hånd — se `erPersonfelt`. `feltperson.js` avviser alt annet ved
     * innsending, så en velger som tilbød dem ville tilbudt noe som ikke
     * virker.
     *
     * Har skjemaet ingen av delene, vises velgeren likevel — deaktivert, med
     * grunnen. En kontroll som forsvinner, forklarer ingenting.
     *
     * LEGGER TIL VED VALG, ikke ved et klikk på en knapp ved siden av.
     *
     * Fram til 26.10.2026 var dette en nedtrekk PLUSS en «+ Feltreferanse»-
     * knapp. Roller og Team i det SAMME panelet legger til med én gang man
     * velger. Tre kontroller, to oppførsler — og den ene som krevde et ekstra
     * klikk så ut som om den var ferdig når valget sto i nedtrekket.
     *
     * Utslaget i prod: et behandlingssteg ble lagret uten behandler, med
     * valget synlig i nedtrekket. Diagnosen meldte riktig at steget ikke
     * hadde noen — men ingenting pekte på hvorfor, og nedtrekket så ut som
     * et svar.
     */
    function byggFeltperson() {
        const boks = document.createElement('div');
        boks.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 6px 0 0 0;';

        const aktuelle = feltReferanser.filter(erPersonfelt);

        const velg = document.createElement('select');
        velg.style.cssText = `flex: 1; min-width: 180px; padding: 3px 8px; font-size: ${kompakt ? '12px' : '13px'}; border: 1px solid var(--input-border, #d1d1d6); border-radius: 6px;`;
        const tom = document.createElement('option');
        tom.value = '';
        tom.textContent = aktuelle.length > 0
            ? 'e-post fra felt…'
            : '(skjemaet har ingen E-post-felt eller persondatakilde-felt)';
        velg.appendChild(tom);
        for (const f of aktuelle) {
            const o = document.createElement('option');
            o.value = f.ref;
            // Datakilden i etiketten: to felter kan hete det samme, og
            // «hvor kommer adressen fra» er det skjemaeieren må kunne se
            // uten å åpne feltet.
            const kilde = datakildenTil(f);
            o.textContent = kilde ? `${f.tekst} (${kilde})` : f.tekst;
            velg.appendChild(o);
        }
        velg.disabled = aktuelle.length === 0;
        velg.title = aktuelle.length > 0
            ? 'Adressen hentes fra innsenderens svar når skjemaet sendes inn'
            : 'Krever et E-post-felt, eller et flervalgsfelt med en persondatakilde.';

        velg.addEventListener('change', () => {
            const ref = velg.value;
            if (!ref) return;
            // Sperre. Nedtrekket er allerede filtrert, men lista kan komme fra
            // en kaller som ikke sendte `type` — og da skal vi heller la være
            // enn å legge inn en referanse som avvises ved innsending.
            const valgt = feltReferanser.find(f => f.ref === ref);
            if (!erPersonfelt(valgt)) {
                velg.value = '';
                alert(`Bare felter av typen ${FELTPERSON_TYPER.join(', ')} — eller flervalgsfelter `
                    + `som henter valgene fra ${FELTPERSON_DATAKILDER.join(' eller ')} — `
                    + 'kan brukes som mottaker.');
                return;
            }
            const streng = `{${ref}}`;
            // Nullstill uansett: står valget igjen i nedtrekket etter at chipen
            // er lagt til, ser kontrollen ut som om den ikke gjorde noe — og
            // det var nettopp den tvetydigheten som kostet en prod-runde.
            velg.value = '';
            if (!state.Personer.includes(streng)) {
                state.Personer.push(streng);
                ferdig();
                render();
            }
        });

        boks.append(velg);
        return boks;
    }

    // ==================== Roller ====================
    function byggRollerSeksjon() {
        const sek = seksjon('Roller', '(fra rolle-adm — henter innehavere dynamisk)');

        const tilgjengelige = rolleGrupper
            .map(g => ({ verdi: grupperTilRolleStreng(g), visning: rolleTilVisning(grupperTilRolleStreng(g)) }))
            .filter(o => !state.Roller.includes(o.verdi));
        const placeholder = rolleGrupper.length === 0
            ? '(ingen roller registrert — bruk rolle-adm)'
            : 'Søk og velg rolle…';
        sek.appendChild(byggSokDropdown({
            placeholder,
            alternativer: tilgjengelige,
            onVelg: (v) => {
                if (!state.Roller.includes(v)) {
                    state.Roller.push(v);
                    ferdig();
                    render();
                }
            }
        }));

        if (feltReferanser.length > 0) sek.appendChild(byggDynamiskRolle());

        // Chip-liste for valgte roller
        sek.appendChild(byggChipListe('Roller', state.Roller, () => false, null, {
            visning: rolleTilVisning
        }));
        for (const rolle of state.Roller) sek.appendChild(byggInnehavere(rolle));
        return sek;
    }

    /**
     * Én linje under rollechipen med hvem som faktisk sitter i rollen.
     *
     * Grunnen er ikke bekvemmelighet. En rolle uten innehavere ser helt riktig
     * ut i editoren, og feilen viser seg først som en varsling som aldri kom —
     * `samleBehandlerMottakere` hopper stille over når lista er tom. Med
     * antallet synlig her oppdages det mens skjematypen settes opp.
     *
     * Hentes latt: raden tegnes med en gang og fylles når svaret kommer. En
     * treg rolleoppslag skal ikke holde igjen resten av editoren.
     */
    function byggInnehavere(rolle) {
        const rad = document.createElement('div');
        rad.style.cssText = `font-size: ${kompakt ? '10px' : '11px'}; color: var(--text-secondary); margin: 2px 0 0 10px;`;

        if (erDynamiskRolle(rolle)) {
            rad.textContent = `${rolleTilVisning(rolle)}: omfanget hentes fra skjemaet — innehaverne avgjøres ved innsending`;
            return rad;
        }

        rad.textContent = `${rolleTilVisning(rolle)}: …`;
        hentInnehavere(api, rolle).then(innehavere => {
            if (innehavere === null) {
                // Vet ikke. Å skrive «ingen innehavere» her ville vært en
                // påstand vi ikke har dekning for, og nettopp den påstanden
                // er den som får noen til å legge inn en person for sikkerhets
                // skyld.
                rad.textContent = '';
                return;
            }
            if (innehavere.length === 0) {
                rad.textContent = `${rolleTilVisning(rolle)}: ingen innehavere — ingen vil bli varslet`;
                rad.style.color = 'var(--warning, #ff9500)';
                return;
            }
            const navn = innehavere.map(innehaverNavn);
            const vis = navn.slice(0, 5).join(', ');
            rad.textContent = `${rolleTilVisning(rolle)}: ${vis}${navn.length > 5 ? ` … (${navn.length} i alt)` : ''}`;
            // Hele lista i tooltip når den er kuttet.
            if (navn.length > 5) rad.title = navn.join('\n');
        });
        return rad;
    }

    // ==================== Dynamisk rolle ====================
    // "Klassesjef" + feltet «Klasse» → "Klassesjef({2-01})". Rollenavnet er
    // fritekst med forslag, fordi rollen kan være tom i rollelista når
    // skjematypen settes opp (klassesjefer legges inn manuelt per termin).
    function byggDynamiskRolle() {
        const boks = document.createElement('div');
        boks.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 6px 0;';

        const rolleNavn = [...new Set(rolleGrupper.map(g => g.Rolle).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'nb'));
        const listeId = `dyn-rolle-${Math.random().toString(36).slice(2, 9)}`;
        const datalist = document.createElement('datalist');
        datalist.id = listeId;
        for (const n of rolleNavn) {
            const o = document.createElement('option');
            o.value = n;
            datalist.appendChild(o);
        }

        const navnInput = document.createElement('input');
        navnInput.type = 'text';
        navnInput.setAttribute('list', listeId);
        navnInput.placeholder = 'Rollenavn (f.eks. Klassesjef)';
        navnInput.style.cssText = `flex: 1; min-width: 140px; padding: 3px 8px; font-size: ${kompakt ? '12px' : '13px'}; border: 1px solid var(--input-border, #d1d1d6); border-radius: 6px;`;

        const feltSelect = document.createElement('select');
        feltSelect.style.cssText = `flex: 1; min-width: 160px; padding: 3px 8px; font-size: ${kompakt ? '12px' : '13px'}; border: 1px solid var(--input-border, #d1d1d6); border-radius: 6px;`;
        const tom = document.createElement('option');
        tom.value = '';
        tom.textContent = 'omfang fra felt…';
        feltSelect.appendChild(tom);
        for (const f of feltReferanser) {
            const o = document.createElement('option');
            o.value = f.ref;
            o.textContent = f.tekst;
            feltSelect.appendChild(o);
        }

        const knapp = document.createElement('button');
        knapp.type = 'button';
        knapp.textContent = '+ Dynamisk rolle';
        knapp.title = 'Omfanget hentes fra innsenderens svar når skjemaet sendes inn';
        knapp.style.cssText = 'padding: 4px 10px; font-size: 12px; border: 1px solid var(--accent); background: transparent; color: var(--accent); border-radius: 4px; cursor: pointer;';
        knapp.addEventListener('click', () => {
            const navn = navnInput.value.trim();
            const ref = feltSelect.value;
            if (!navn || !ref) {
                alert('Velg både rollenavn og felt.');
                return;
            }
            const streng = `${navn}({${ref}})`;
            if (!state.Roller.includes(streng)) {
                state.Roller.push(streng);
                ferdig();
                render();
            }
        });

        boks.append(datalist, navnInput, feltSelect, knapp);
        return boks;
    }

    // ==================== Team ====================
    function byggTeamSeksjon() {
        const sek = seksjon('Team', '(fra Teammedlemskap-cache — oppdatert av PA-flyt)');

        const velger = document.createElement('div');
        velger.style.cssText = 'display: flex; gap: 6px; margin-bottom: 6px;';

        const tilgjengelige = teamNavn
            .filter(t => !state.Team.includes(t))
            .map(t => ({ verdi: t, visning: t }));
        const placeholder = teamNavn.length === 0
            ? '(ingen team i cachen — søk eksternt)'
            : 'Søk og velg team…';

        const dropdown = byggSokDropdown({
            placeholder,
            alternativer: tilgjengelige,
            onVelg: (v) => {
                if (!state.Team.includes(v)) {
                    state.Team.push(v);
                    ferdig();
                    render();
                }
            }
        });
        dropdown.style.flex = '1';
        velger.appendChild(dropdown);

        if (api) {
            const sokBtn = document.createElement('button');
            sokBtn.type = 'button';
            sokBtn.textContent = 'Søk eksternt…';
            sokBtn.style.cssText = 'padding: 4px 10px; font-size: 12px; border: 1px solid var(--accent); background: transparent; color: var(--accent); border-radius: 4px; cursor: pointer;';
            sokBtn.title = 'Søk i Graph og last team-medlemmer inn i cachen';
            sokBtn.addEventListener('click', () => sokEksterntTeam(sokBtn));
            velger.appendChild(sokBtn);
        }
        sek.appendChild(velger);

        sek.appendChild(byggChipListe('Team', state.Team, () => false, null));
        return sek;
    }

    // ==================== Søkbar dropdown ====================
    // Gjenbrukbar helper: input-felt som viser filtrerbar liste under.
    // { placeholder, alternativer: [{verdi, visning}], onVelg(verdi) }
    function byggSokDropdown({ placeholder, alternativer, onVelg }) {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'position: relative;';

        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = placeholder || 'Søk…';
        input.style.cssText = `width: 100%; padding: 4px 8px; font-size: 13px; border: 1px solid var(--input-border, #d1d1d6); border-radius: 6px; box-sizing: border-box;`;
        input.readOnly = alternativer.length === 0;
        wrap.appendChild(input);

        const liste = document.createElement('div');
        liste.style.cssText = `position: absolute; top: 100%; left: 0; right: 0; z-index: 100;
            background: var(--bg-input, white); border: 1px solid var(--input-border, #d1d1d6);
            border-radius: 6px; max-height: 240px; overflow-y: auto; display: none;
            box-shadow: 0 4px 12px rgba(0,0,0,0.08); margin-top: 2px;`;
        wrap.appendChild(liste);

        function renderListe() {
            const q = input.value.trim().toLowerCase();
            const filtrert = q
                ? alternativer.filter(a => a.visning.toLowerCase().includes(q))
                : alternativer;
            liste.innerHTML = '';
            if (filtrert.length === 0) {
                const tom = document.createElement('div');
                tom.style.cssText = 'padding: 8px 10px; color: var(--text-secondary); font-size: 12px; font-style: italic;';
                tom.textContent = q ? 'Ingen treff.' : '(tom)';
                liste.appendChild(tom);
                return;
            }
            for (const a of filtrert.slice(0, 100)) {
                const rad = document.createElement('div');
                rad.textContent = a.visning;
                rad.style.cssText = 'padding: 6px 10px; font-size: 13px; cursor: pointer;';
                rad.addEventListener('mouseenter', () => { rad.style.background = 'var(--accent-light)'; });
                rad.addEventListener('mouseleave', () => { rad.style.background = ''; });
                rad.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    liste.style.display = 'none';
                    onVelg(a.verdi);
                });
                liste.appendChild(rad);
            }
        }

        input.addEventListener('focus', () => {
            renderListe();
            liste.style.display = 'block';
        });
        input.addEventListener('input', () => {
            renderListe();
            liste.style.display = 'block';
        });
        input.addEventListener('blur', () => {
            // Kort delay så mousedown på rad rekker å registrere
            setTimeout(() => { liste.style.display = 'none'; }, 150);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { input.blur(); }
        });

        return wrap;
    }

    async function sokEksterntTeam(knapp) {
        const sok = prompt('Skriv team-navn eller del av navn å søke etter i Graph:');
        if (!sok || !sok.trim()) return;
        const opprinneligTekst = knapp.textContent;
        knapp.textContent = 'Søker…';
        knapp.disabled = true;
        try {
            const treff = await api.post('/api/team/sok-eksternt', { sok: sok.trim() });
            if (!Array.isArray(treff) || treff.length === 0) {
                alert('Ingen treff.');
                return;
            }
            const linjer = treff.map((t, i) => `${i + 1}. ${t.DisplayName || t.navn || t.Navn || t.Id}`).join('\n');
            const valg = prompt(`Fant ${treff.length} team. Skriv nummeret på det du vil laste inn:\n\n${linjer}`);
            const idx = Number(valg) - 1;
            if (!(idx >= 0 && idx < treff.length)) return;
            const valgtTeam = treff[idx];
            const teamId = valgtTeam.Id || valgtTeam.id || '';
            const teamNavnValgt = valgtTeam.DisplayName || valgtTeam.navn || valgtTeam.Navn || '';
            knapp.textContent = 'Laster medlemmer…';
            const res = await api.post('/api/team/last-medlemmer', { teamId, teamNavn: teamNavnValgt });
            invaliderTeamCache();
            const nye = await hentTeamNavn(api);
            teamNavn.length = 0;
            teamNavn.push(...nye);
            if (!state.Team.includes(res.Team)) state.Team.push(res.Team);
            ferdig();
            render();
            alert(`Lastet ${res.antallMedlemmer} medlemmer for "${res.Team}".`);
        } catch (e) {
            alert('Feil: ' + e.message);
        } finally {
            knapp.textContent = opprinneligTekst;
            knapp.disabled = false;
        }
    }

    // ==================== Bygg-helpere ====================
    function seksjon(tittel, hint) {
        const div = document.createElement('div');
        div.style.cssText = `padding: ${kompakt ? '6px 8px' : '8px 10px'}; border: 1px solid var(--border-color); border-radius: 8px; background: rgba(0,0,0,0.02);`;

        const h = document.createElement('div');
        h.style.cssText = `font-weight: 600; font-size: ${kompakt ? '11px' : '12px'}; margin-bottom: 6px;`;
        h.textContent = tittel;
        if (hint) {
            const s = document.createElement('span');
            s.style.cssText = 'font-weight: 400; color: var(--text-secondary); margin-left: 6px;';
            s.textContent = hint;
            h.appendChild(s);
        }
        div.appendChild(h);
        return div;
    }

    function byggChipListe(navn, liste, onLeggTil, placeholder, opts = {}) {
        const div = document.createElement('div');
        div.style.cssText = 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center;';

        const visning = opts.visning || (x => x);

        for (let i = 0; i < liste.length; i++) {
            const chip = document.createElement('span');
            chip.style.cssText = `display: inline-flex; align-items: center; gap: 4px; padding: 3px 4px 3px 10px; background: var(--accent-light); color: var(--accent); border-radius: 12px; font-size: ${kompakt ? '11px' : '12px'};`;
            const t = document.createElement('span');
            t.textContent = visning(liste[i]);
            chip.appendChild(t);

            const fjern = document.createElement('button');
            fjern.type = 'button';
            fjern.textContent = '×';
            fjern.title = 'Fjern';
            fjern.style.cssText = 'border: none; background: transparent; color: inherit; cursor: pointer; padding: 0 4px; font-size: 14px; line-height: 1;';
            fjern.addEventListener('click', () => {
                liste.splice(i, 1);
                ferdig();
                render();
            });
            chip.appendChild(fjern);
            div.appendChild(chip);
        }

        if (placeholder !== null) {
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.placeholder = placeholder;
            inp.style.cssText = `flex: 1; min-width: 140px; padding: 3px 8px; font-size: ${kompakt ? '12px' : '13px'}; border: 1px solid var(--input-border, #d1d1d6); border-radius: 6px;`;
            const forsokLeggTil = () => {
                const raw = inp.value;
                if (!raw.trim()) return;
                const deler = raw.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
                let noeLagtTil = false;
                for (const d of deler) if (onLeggTil(d)) noeLagtTil = true;
                if (noeLagtTil) render();
                else inp.value = '';
            };
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
                    e.preventDefault();
                    forsokLeggTil();
                }
            });
            inp.addEventListener('blur', forsokLeggTil);
            div.appendChild(inp);
        }

        return div;
    }

    render();
    return {
        oppdater: (nyVerdi) => { state = normaliserVerdi(nyVerdi); render(); },
        destroy: () => { container.innerHTML = ''; }
    };
}
