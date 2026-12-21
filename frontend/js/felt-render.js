/**
 * Felles felt-rendering brukt av utfylling, visning, register og editor.
 *
 * Alle sider som viser eller redigerer skjemafelter skal gå gjennom denne
 * modulen — nye felttyper legges til her ett sted.
 *
 * Eksport:
 *   FELTTYPER                          — liste over alle støttede typer (for editor)
 *   byggEditWidget(felt, feltId, initialSvar)  → HTMLElement  (input for utfylling/redigering)
 *   byggReadonlyVisning(felt, svar)    → HTMLElement          (formatert visning)
 *   hentSvarFraDom(feltId, type)       → string[]             (samle svar etter utfylling)
 *   formatSvarVerdi(felt, verdi)       → string               (formatter én verdi som tekst)
 *   valider(felt, svar)                → { ok, feilmelding? } (validering av felt-svar)
 *   escapeHtml(s)                      → string               (utility)
 */
import { escapeHtml, escapeJsIAttributt } from './escape.js';
import { formatStorrelse } from './storrelse.js';
import { forsteBrudd } from './vilkar.js';
import { api } from './api-client.js';
import { tilMgrs, tolkKoordinater, stedSvar, stedTekst, kartlenke } from './sted.js';
import * as delskjema from './delskjema.js';


export const FELTTYPER = [
    'Informasjon',
    'Tekst',
    'Tall',
    'Valuta',
    'E-post',
    'Fodselsnummer',
    'Kontonummer',
    'Postnummer',
    'Sted',
    'Dato',
    'Tidspunkt',
    'Skala',
    'Flervalg-knapper',
    'Flervalg-dropdown',
    'Opplasting',
    'Innsenderdata',
    'Delskjema'
];

// Maks fil-størrelse (må matche backend-grensen)
const MAX_FIL_STORRELSE = 4 * 1024 * 1024;

// Filtyper som kan velges per Opplasting-felt (Tillatte_filtyper).
// Standard: alle tre grupper hvis feltet ikke spesifiserer noe.
const FILTYPER = {
    Office: {
        ext: ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'],
        mime: [
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        ],
        tekst: 'Office-filer'
    },
    PDF: { ext: ['.pdf'], mime: ['application/pdf'], tekst: 'PDF' },
    Bilder: {
        ext: ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg'],
        mime: ['image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/webp', 'image/svg+xml'],
        tekst: 'bilder'
    }
};

function tillatteFiltyperFor(felt) {
    const valgte = Array.isArray(felt?.Tillatte_filtyper) && felt.Tillatte_filtyper.length > 0
        ? felt.Tillatte_filtyper
        : ['Office', 'PDF', 'Bilder'];
    const ext = [], mime = [], tekstDeler = [];
    for (const k of valgte) {
        if (FILTYPER[k]) {
            ext.push(...FILTYPER[k].ext);
            mime.push(...FILTYPER[k].mime);
            tekstDeler.push(FILTYPER[k].tekst);
        }
    }
    return { ext, mime, tekst: tekstDeler.join(', ') };
}

function filErTillatt(fil, tillatte) {
    const navn = String(fil.name || '').toLowerCase();
    const extOk = tillatte.ext.some(e => navn.endsWith(e.toLowerCase()));
    // MIME kan være tom fra noen nettlesere; fall tilbake til extension
    const mimeOk = !fil.type || tillatte.mime.includes(fil.type);
    return extOk && mimeOk;
}

// ==================== EDIT WIDGETS ====================

/**
 * Bygger et input-element (eller wrapper) for utfylling/redigering.
 * Returnerer HTMLElement som skal appendes til .felt-wrapperen etter label.
 * initialSvar er array av strings (kan være tom).
 */
export function byggEditWidget(felt, feltId, initialSvar = []) {
    const førsteSvar = initialSvar && initialSvar.length > 0 ? initialSvar[0] : '';
    switch (felt.Type) {
        case 'Informasjon': return _lagInformasjon(felt);
        case 'Tekst': return felt.Flerlinje ? _lagTextarea(feltId, førsteSvar) : _lagTextInput(feltId, førsteSvar);
        case 'Tall': return _lagNumberInput(feltId, førsteSvar, felt.Min_verdi, felt.Max_verdi);
        case 'Valuta': return _lagValutaInput(feltId, førsteSvar);
        case 'E-post': return _lagEpostInput(feltId, førsteSvar);
        case 'Fodselsnummer': return _lagFodselsnummerInput(feltId, førsteSvar);
        case 'Kontonummer': return _lagKontonummerInput(feltId, førsteSvar);
        case 'Postnummer': return _lagPostnummerInput(feltId, initialSvar);
        case 'Sted': return _lagStedInput(feltId, initialSvar);
        case 'Dato': return _lagDateInput(feltId, førsteSvar);
        case 'Tidspunkt': return _lagTimeInput(feltId, førsteSvar);
        case 'Skala': return _lagSkala(felt, feltId, førsteSvar);
        case 'Flervalg-knapper': return _lagFlervalgKnapper(felt, feltId, initialSvar);
        case 'Flervalg-dropdown': return _lagFlervalgDropdown(felt, feltId, initialSvar);
        case 'Opplasting': return _lagOpplasting(felt, feltId, initialSvar);
        case 'Innsenderdata': return _lagInnsenderdata(felt, feltId, initialSvar);
        case 'Delskjema': return _lagDelskjema(felt, feltId, initialSvar);
        default: return _lagUkjentType(felt.Type);
    }
}

/**
 * Innsenderdata (07.12.2026): opplysninger om den som fyller ut, fra HR eller
 * FS, LÅST. Verdiene kommer fra serveren (`felt.Innsenderdata`, satt av
 * api/src/lib/innsenderdata.js når skjematypen hentes), og serveren slår opp
 * på nytt ved lagring — det som står her, er bare det innsenderen ser.
 * Meldingen sier hvor feil skal meldes: i kilden, ikke i skjemaet.
 */
function _lagInnsenderdata(felt, feltId, initialSvar) {
    const fra = felt.Innsenderdata;
    const verdier = Array.isArray(fra?.Verdier) ? fra.Verdier : (initialSvar || []);
    const boks = document.createElement('div');
    boks.className = 'innsenderdata';
    boks.dataset.feltId = feltId;
    boks._verdier = [...verdier];
    boks.style.cssText = 'padding: 10px 12px; border-radius: var(--radius-sm, 8px); background: var(--bg-svar, #f2f2f7); border: 1px dashed var(--input-border, #d1d1d6);';
    if (verdier.length === 0) {
        const tom = document.createElement('div');
        tom.style.cssText = 'color: var(--text-secondary, #8e8e93); font-style: italic;';
        tom.textContent = '(ingen opplysning)';
        boks.appendChild(tom);
    } else if (verdier.length === 1) {
        const v = document.createElement('div');
        v.textContent = verdier[0];
        boks.appendChild(v);
    } else {
        const ul = document.createElement('ul');
        ul.style.cssText = 'margin: 0; padding-left: 20px;';
        for (const t of verdier) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
        boks.appendChild(ul);
    }
    if (fra?.Melding) {
        const m = document.createElement('div');
        m.className = 'innsenderdata-melding';
        m.style.cssText = 'margin-top: 6px; font-size: 12px; color: var(--text-secondary, #8e8e93);';
        m.textContent = `🔒 ${fra.Melding}`;
        boks.appendChild(m);
    }
    return boks;
}

function _lagInformasjon(felt) {
    const div = document.createElement('div');
    div.className = 'informasjon';
    // Rendrer Markdown med levende lenker når Tekst.Format === 'Markdown',
    // ellers plain tekst. renderTekst håndterer HTML-escape.
    if (felt.Tekst?.Format === 'Markdown') {
        div.innerHTML = renderTekst(felt.Tekst);
    } else {
        div.textContent = felt.Tekst?.Verdi || felt.Tekst?.Innhold || '';
    }
    return div;
}

function _lagTextInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'text';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    return el;
}

function _lagTextarea(feltId, verdi) {
    const el = document.createElement('textarea');
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    return el;
}

function _lagNumberInput(feltId, verdi, min, maks) {
    const el = document.createElement('input');
    el.type = 'number';
    el.id = feltId;
    el.name = feltId;
    if (verdi !== '' && verdi != null) el.value = verdi;
    if (min != null) el.min = min;
    if (maks != null) el.max = maks;
    return el;
}

function _lagValutaInput(feltId, verdi) {
    const el = _lagNumberInput(feltId, verdi);
    el.step = '0.01';
    el.placeholder = 'kr';
    return el;
}

function _lagEpostInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'email';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    el.placeholder = 'navn@domene.no';
    el.autocomplete = 'email';
    return el;
}

function _lagFodselsnummerInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'text';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    el.inputMode = 'numeric';
    el.pattern = '\\d{11}';
    el.maxLength = 11;
    el.placeholder = '11 siffer';
    return el;
}

function _lagKontonummerInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'text';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    el.inputMode = 'numeric';
    el.pattern = '\\d{11}';
    el.maxLength = 14; // tillat mellomrom/punktum ved skriving; renses ved lagring
    el.placeholder = 'XXXX.XX.XXXXX';
    return el;
}

/**
 * Postnummer med type-ahead mot masterdata.
 * Svar lagres som [postnr, poststed] — frosset for historikk.
 * initialSvar kan være [postnr, poststed] (fra tidligere lagring).
 */
function _lagPostnummerInput(feltId, initialSvar) {
    // initialSvar er array, feltId er unikt
    const initialPostnr = initialSvar && initialSvar.length > 0 ? String(initialSvar[0] || '') : '';
    const initialPoststed = initialSvar && initialSvar.length > 1 ? String(initialSvar[1] || '') : '';

    const wrapper = document.createElement('div');
    wrapper.className = 'postnummer-wrapper';
    wrapper.style.cssText = 'position: relative; display: flex; align-items: center; gap: 8px; max-width: 480px;';

    const input = document.createElement('input');
    input.type = 'text';
    input.id = feltId;
    input.name = feltId;
    input.placeholder = 'Postnr eller poststed';
    input.autocomplete = 'postal-code';
    input.style.cssText = 'flex: 1; min-width: 180px;';
    input.value = initialPostnr && initialPoststed ? `${initialPostnr} ${initialPoststed}` : initialPostnr;
    input.dataset.postnr = initialPostnr;
    input.dataset.poststed = initialPoststed;

    const dropdown = document.createElement('div');
    dropdown.className = 'postnummer-forslag';
    dropdown.style.cssText = 'position: absolute; top: 100%; left: 0; background: var(--bg-input, #fff); border: 1px solid var(--input-border, #ccc); border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,0.12); max-height: 240px; overflow-y: auto; z-index: 50; display: none; margin-top: 2px; min-width: 260px;';

    wrapper.append(input, dropdown);

    let sokeTimer = null;
    let aktivIndeks = -1;

    async function utforSok(query) {
        try {
            const resp = await fetch(`/api/postnumre/sok?q=${encodeURIComponent(query)}&maks=10`);
            if (!resp.ok) { dropdown.style.display = 'none'; return; }
            const treff = await resp.json();
            visForslag(treff);
        } catch (_) {
            dropdown.style.display = 'none';
        }
    }

    function visForslag(treff) {
        aktivIndeks = -1;
        if (!Array.isArray(treff) || treff.length === 0) {
            dropdown.style.display = 'none';
            return;
        }
        dropdown.innerHTML = '';
        treff.forEach((t, i) => {
            const rad = document.createElement('div');
            rad.style.cssText = 'padding: 8px 12px; cursor: pointer; display: flex; gap: 10px; font-size: 14px;';
            rad.dataset.postnr = t.Postnr;
            rad.dataset.poststed = t.Poststed;
            rad.innerHTML = `<span style="font-variant-numeric: tabular-nums; min-width: 44px; color: var(--text-secondary);">${escapeHtml(t.Postnr)}</span><span>${escapeHtml(t.Poststed)}</span>`;
            rad.addEventListener('mouseenter', () => {
                Array.from(dropdown.children).forEach((r, idx) => {
                    r.style.background = idx === i ? 'var(--accent-light, rgba(10,132,255,0.12))' : '';
                });
                aktivIndeks = i;
            });
            rad.addEventListener('mousedown', e => e.preventDefault());
            rad.addEventListener('click', () => velgForslag(t));
            dropdown.appendChild(rad);
        });
        dropdown.style.display = 'block';
    }

    function velgForslag(t) {
        input.value = `${t.Postnr} ${t.Poststed}`;
        input.dataset.postnr = t.Postnr;
        input.dataset.poststed = t.Poststed;
        dropdown.style.display = 'none';
    }

    input.addEventListener('input', () => {
        // Ved endring nullstilles dataset — må velges på nytt for gyldig svar
        input.dataset.postnr = '';
        input.dataset.poststed = '';

        const raa = input.value.trim();
        if (sokeTimer) clearTimeout(sokeTimer);
        if (raa.length === 0) { dropdown.style.display = 'none'; return; }
        const første = raa.split(/\s+/)[0];
        if (/^[A-Za-zÆØÅæøå]/.test(første) && første.length < 2) {
            dropdown.style.display = 'none';
            return;
        }
        sokeTimer = setTimeout(() => utforSok(første), 200);
    });

    input.addEventListener('keydown', e => {
        const rader = dropdown.children;
        if (e.key === 'ArrowDown' && rader.length > 0) {
            e.preventDefault();
            aktivIndeks = Math.min(aktivIndeks + 1, rader.length - 1);
            Array.from(rader).forEach((r, i) => r.style.background = i === aktivIndeks ? 'var(--accent-light, rgba(10,132,255,0.12))' : '');
            rader[aktivIndeks]?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'ArrowUp' && rader.length > 0) {
            e.preventDefault();
            aktivIndeks = Math.max(aktivIndeks - 1, 0);
            Array.from(rader).forEach((r, i) => r.style.background = i === aktivIndeks ? 'var(--accent-light, rgba(10,132,255,0.12))' : '');
            rader[aktivIndeks]?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' && aktivIndeks >= 0) {
            e.preventDefault();
            const rad = rader[aktivIndeks];
            if (rad?.dataset.postnr) velgForslag({ Postnr: rad.dataset.postnr, Poststed: rad.dataset.poststed || '' });
        } else if (e.key === 'Escape') {
            dropdown.style.display = 'none';
        }
    });

    input.addEventListener('blur', () => {
        setTimeout(() => dropdown.style.display = 'none', 150);
    });

    return wrapper;
}

/**
 * Sted: stedsnavn og posisjon (04.12.2026). Formen står i js/sted.js.
 *
 * Posisjonen hentes BARE når brukeren trykker på knappen — aldri
 * automatisk: enheten er ikke nødvendigvis på stedet det gjelder, og en
 * posisjon er en personopplysning. Den kan alltid skrives inn eller rettes
 * for hånd. Navneforslag fra Kartverket (GET /api/sted/navn) er forslag;
 * navnet er det brukeren skriver.
 */
function _lagStedInput(feltId, initialSvar) {
    const svar = Array.isArray(initialSvar) ? initialSvar : [];
    const wrapper = document.createElement('div');
    wrapper.className = 'sted-wrapper';
    wrapper.dataset.feltId = feltId;
    wrapper.style.cssText = 'display: flex; flex-direction: column; gap: 6px; max-width: 520px;';
    wrapper._noyaktighet = Number(svar[3]) || null;

    const navn = document.createElement('input');
    navn.type = 'text';
    navn.id = feltId;
    navn.name = feltId;
    navn.placeholder = 'Stedsnavn';
    navn.value = String(svar[0] || '');

    const rad = document.createElement('div');
    rad.style.cssText = 'display: flex; gap: 8px; flex-wrap: wrap; align-items: center;';
    const knapp = document.createElement('button');
    knapp.type = 'button';
    knapp.className = 'knapp mini sekundær sted-posisjon';
    knapp.textContent = '📍 Bruk min posisjon';
    const koord = document.createElement('input');
    koord.type = 'text';
    koord.id = `${feltId}-koord`;
    koord.inputMode = 'decimal';
    koord.placeholder = 'Breddegrad, lengdegrad — f.eks. 59.91273, 10.74609';
    koord.style.cssText = 'flex: 1; min-width: 220px;';
    koord.value = svar[1] && svar[2] ? `${svar[1]}, ${svar[2]}` : '';
    rad.append(knapp, koord);

    const info = document.createElement('div');
    info.className = 'sted-info';
    info.style.cssText = 'font-size: 12px; color: var(--text-secondary);';
    const forslag = document.createElement('div');
    forslag.className = 'sted-forslag';
    forslag.style.cssText = 'display: flex; gap: 6px; flex-wrap: wrap;';
    const status = document.createElement('div');
    status.className = 'sted-status';
    status.style.cssText = 'font-size: 12px; color: var(--text-secondary);';

    // Statuslinja over forslagene: «Velg et navn …» skal leses før knappene.
    wrapper.append(navn, rad, info, status, forslag);

    function oppdaterInfo() {
        info.textContent = '';
        const p = tolkKoordinater(koord.value);
        if (!koord.value.trim()) return;
        if (!p) { info.textContent = 'Skriv breddegrad og lengdegrad, f.eks. 59.91273, 10.74609'; return; }
        const deler = [];
        const mgrs = tilMgrs(p.lat, p.lon);
        if (mgrs) deler.push(`MGRS ${mgrs}`);
        if (wrapper._noyaktighet) deler.push(`±${Math.round(wrapper._noyaktighet)} m`);
        info.append(document.createTextNode(deler.join(' · ') + (deler.length ? ' · ' : '')));
        const a = document.createElement('a');
        a.href = kartlenke(p.lat, p.lon);
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Vis i kart';
        info.append(a);
    }

    async function foreslaNavn(lat, lon) {
        forslag.textContent = '';
        try {
            const res = await api.get(`/api/sted/navn?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
            const liste = Array.isArray(res?.forslag) ? res.forslag : [];
            if (liste.length === 0) {
                status.textContent = res?.feil ? `Fant ingen stedsnavn (${res.feil}). Skriv navnet selv.` : 'Fant ingen stedsnavn i nærheten. Skriv navnet selv.';
                return;
            }
            status.textContent = navn.value.trim() ? 'Forslag fra Kartverket:' : 'Velg et navn, eller skriv ditt eget:';
            for (const f of liste) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'knapp mini sekundær';
                b.textContent = f.meter != null ? `${f.navn} (${f.meter} m)` : f.navn;
                b.title = f.type || '';
                b.addEventListener('click', () => {
                    navn.value = f.navn;
                    navn.dispatchEvent(new Event('change', { bubbles: true }));
                });
                forslag.append(b);
            }
        } catch (_) {
            status.textContent = 'Kunne ikke hente navneforslag. Skriv navnet selv.';
        }
    }

    knapp.addEventListener('click', () => {
        if (!globalThis.navigator?.geolocation) {
            status.textContent = 'Denne nettleseren kan ikke gi posisjon. Skriv inn koordinatene.';
            return;
        }
        status.textContent = 'Henter posisjon…';
        knapp.disabled = true;
        navigator.geolocation.getCurrentPosition((pos) => {
            knapp.disabled = false;
            const { latitude, longitude, accuracy } = pos.coords;
            koord.value = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
            wrapper._noyaktighet = Number.isFinite(accuracy) ? accuracy : null;
            status.textContent = '';
            oppdaterInfo();
            koord.dispatchEvent(new Event('change', { bubbles: true }));
            foreslaNavn(latitude, longitude);
        }, (feil) => {
            knapp.disabled = false;
            status.textContent = feil?.code === 1
                ? 'Posisjon er ikke tillatt. Slå på stedstjenester for nettleseren (iPhone/iPad: Innstillinger → Personvern → Stedstjenester), eller skriv inn koordinatene.'
                : feil?.code === 3
                    ? 'Fant ikke posisjonen i tide. Prøv igjen, eller skriv inn koordinatene.'
                    : 'Posisjonen er ikke tilgjengelig. Skriv inn koordinatene.';
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });

    // Skrevet for hånd: nøyaktigheten fra enheten gjelder ikke lenger.
    koord.addEventListener('input', () => { wrapper._noyaktighet = null; oppdaterInfo(); });
    koord.addEventListener('change', () => {
        const p = tolkKoordinater(koord.value);
        if (p && !wrapper._noyaktighet) foreslaNavn(p.lat, p.lon);
    });

    oppdaterInfo();
    return wrapper;
}

function _lagDateInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'date';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    return el;
}

function _lagTimeInput(feltId, verdi) {
    const el = document.createElement('input');
    el.type = 'time';
    el.id = feltId;
    el.name = feltId;
    el.value = verdi;
    return el;
}

function _lagSkala(felt, feltId, valgtVerdi) {
    const container = document.createElement('div');
    container.className = 'skala';
    const valg = (felt.Valg || []).filter(v => v.Valg_nr != null && !isNaN(Number(v.Valg_nr)));
    if (valg.length === 0) return container;

    // Legacy-mønster: rendre ALLE heltall fra min til max — også de uten eksplisitt Tekst.
    // Tekst vises kun for de Valg_nr som har det (typisk endepunkter).
    const nummer = valg.map(v => Number(v.Valg_nr));
    const min = Math.min(...nummer);
    const max = Math.max(...nummer);
    const tekstMap = {};
    for (const v of valg) tekstMap[Number(v.Valg_nr)] = v.Tekst || '';

    for (let i = min; i <= max; i++) {
        const item = document.createElement('label');
        item.className = 'skala-valg';
        const nr = document.createElement('span');
        nr.className = 'skala-nummer';
        nr.textContent = i;
        item.appendChild(nr);

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = feltId;
        input.value = String(i);
        if (String(valgtVerdi) === String(i)) input.checked = true;
        item.appendChild(input);

        if (tekstMap[i]) {
            const t = document.createElement('span');
            t.className = 'skala-tekst';
            t.textContent = tekstMap[i];
            item.appendChild(t);
        }
        container.appendChild(item);
    }
    return container;
}

function _lagFlervalgKnapper(felt, feltId, initialSvar) {
    const container = document.createElement('div');
    container.className = 'flervalg-knapper';
    container.dataset.feltId = feltId;
    // MerkAlle opphever grensa — samme regel som i dropdownen.
    const maks = felt.MerkAlle ? Infinity : (felt.Max_valg || 1);
    let antallValgt = 0;
    // Ikke noe søkefelt her — alle knappene er synlige samtidig, så et søk som
    // skjuler dem er mer forvirrende enn nyttig. Søk hører hjemme i dropdownen.
    const valgListe = felt.Valg || [];

    let merkAlle = null;
    let fjernAlle = null;
    if (felt.MerkAlle) {
        _sikreDropdownStil();
        const verktoy = document.createElement('div');
        verktoy.className = 'dropdown-verktoy';
        verktoy.style.cssText = 'width: 100%; margin: 0 0 4px 0;';
        merkAlle = document.createElement('button');
        merkAlle.type = 'button';
        merkAlle.textContent = 'Velg alle';
        fjernAlle = document.createElement('button');
        fjernAlle.type = 'button';
        fjernAlle.textContent = 'Opphev alle';
        verktoy.append(merkAlle, fjernAlle);
        container.appendChild(verktoy);
    }

    // Uten alternativer tegnet feltet ingenting, bare merkelappen — og en
    // datakilde som ga en tom liste, så ut som et felt som manglet (meldt
    // 07.12.2026). Samme melding som nedtrekket gir.
    if (valgListe.length === 0) {
        const tom = document.createElement('div');
        tom.className = 'flervalg-tom';
        tom.style.cssText = 'color: var(--text-secondary, #8e8e93); font-size: 14px; font-style: italic;';
        tom.textContent = 'Ingen alternativer er definert';
        container.appendChild(tom);
    }

    for (const valg of valgListe) {
        const label = document.createElement('label');
        label.className = 'flervalg-knapp';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.name = `${feltId}[]`;
        // Verdi lagres som value (UPN/kode fra FasteData); Tekst brukes til visning.
        cb.value = valg.Verdi ?? valg.Tekst;
        // initialSvar kan matche enten Verdi eller Tekst (bakoverkompatibelt)
        if ((initialSvar || []).includes(cb.value) || (initialSvar || []).includes(valg.Tekst)) {
            cb.checked = true;
            label.classList.add('selected');
            antallValgt++;
        }
        cb.addEventListener('change', () => {
            if (cb.checked) {
                // For Max_valg=1: automatisk uncheke andre (radio-lignende)
                if (maks === 1) {
                    container.querySelectorAll('.flervalg-knapp input:checked').forEach(other => {
                        if (other !== cb) {
                            other.checked = false;
                            other.closest('label').classList.remove('selected');
                        }
                    });
                    antallValgt = 1;
                } else {
                    antallValgt++;
                }
                label.classList.add('selected');
            } else {
                label.classList.remove('selected');
                antallValgt--;
            }
            oppdaterLaas();
        });
        const span = document.createElement('span');
        span.textContent = valg.Tekst;
        label.append(cb, span);
        container.appendChild(label);
    }
    oppdaterLaas();

    if (merkAlle) {
        const settAlle = (på) => {
            antallValgt = 0;
            container.querySelectorAll('.flervalg-knapp').forEach(k => {
                const c = k.querySelector('input');
                c.checked = på;
                k.classList.toggle('selected', på);
                if (på) antallValgt++;
            });
            // Også her: låsen settes av den ene funksjonen, ikke av en egen
            // `c.disabled = false` som tilfeldigvis stemmer fordi MerkAlle
            // opphever taket.
            oppdaterLaas();
            oppdaterVerktoy();
            // Knappeklikk gir ingen change-hendelse av seg selv, men skjemaet
            // lytter delegert på 'change' for vilkår og avhengige FasteData-felt.
            container.dispatchEvent(new Event('change', { bubbles: true }));
        };
        merkAlle.addEventListener('click', () => settAlle(true));
        fjernAlle.addEventListener('click', () => settAlle(false));
        container.addEventListener('change', oppdaterVerktoy);
        oppdaterVerktoy();
    }

    /**
     * Lås de uvalgte når taket er nådd — men BARE når feltet har plass til
     * flere svar.
     *
     * Ved enkeltvalg skal man kunne bytte ved å klikke den nye verdien. Var de
     * andre knappene låst, måtte brukeren først klikke bort sitt eget svar og
     * deretter velge på nytt: to klikk for å endre «Ja» til «Nei».
     *
     * Regelen fantes i to eksemplarer som var uenige. Endringslytteren hadde
     * `maks > 1`, initialtilstanden hadde den ikke — så et ja/nei-felt med
     * svar var låst fram til første klikk, og åpnet seg etterpå. Nå er det én
     * funksjon, kalt fra begge stedene.
     */
    function oppdaterLaas() {
        container.querySelectorAll('.flervalg-knapp').forEach(k => {
            const c = k.querySelector('input');
            c.disabled = !c.checked && maks > 1 && antallValgt >= maks;
        });
    }

    function oppdaterVerktoy() {
        if (!merkAlle) return;
        const valgte = container.querySelectorAll('.flervalg-knapp input:checked').length;
        merkAlle.disabled = valgte >= valgListe.length;
        fjernAlle.disabled = valgte === 0;
    }

    return container;
}

/**
 * Flervalg-dropdown — kombiboks etter mønster fra referanse-appen.
 *
 * Søkefeltet ER kontrollen: klikk/fokus åpner ei liste med klikkbare
 * alternativer, skriving filtrerer lista, og valgte alternativer vises som
 * chips under. Et nativt <select> ble forsøkt først, men der kan ikke
 * alternativer filtreres pålitelig — «hidden» på <option> ignoreres blant
 * annet av Safari.
 *
 *   felt.Max_valg  — øvre grense for antall valg (1 = enkeltvalg)
 *   felt.MerkAlle  — viser «Merk alle / Fjern alle» og opphever grensa
 *
 * State ligger på wrapper-elementet (._valgte), slik Opplasting-widgeten
 * også gjør, og leses av hentSvarFraDom.
 */

const DROPDOWN_STIL_ID = 'felt-render-dropdown-stil';

// Widgeten er selvstendig: den tar med seg sin egen CSS i stedet for å kreve
// at hver side definerer klassene. Hover og popup lar seg ikke uttrykke med
// inline style.
function _sikreDropdownStil() {
    if (document.getElementById(DROPDOWN_STIL_ID)) return;
    const stil = document.createElement('style');
    stil.id = DROPDOWN_STIL_ID;
    stil.textContent = `
.dropdown-container { position: relative; }
.dropdown-felt { position: relative; }
.dropdown-search {
    width: 100%; padding: 12px 40px 12px 16px; font-size: 15px; cursor: pointer;
    border: 1px solid var(--input-border, #d1d1d6); border-radius: var(--radius-sm, 8px);
    background: var(--bg-input, #fff); color: var(--text-primary, #1c1c1e);
    outline: none; transition: border-color 0.2s, box-shadow 0.2s;
}
.dropdown-search:focus {
    border-color: var(--accent, #0a84ff);
    box-shadow: 0 0 0 4px var(--accent-light, rgba(10, 132, 255, 0.12));
}
.dropdown-search:disabled { opacity: 0.6; cursor: not-allowed; }
.dropdown-felt::after {
    content: ''; position: absolute; top: 50%; right: 14px; width: 9px; height: 9px;
    border-right: 2px solid var(--text-secondary, #6e6e73);
    border-bottom: 2px solid var(--text-secondary, #6e6e73);
    transform: translateY(-75%) rotate(45deg);
    pointer-events: none; transition: transform 0.2s;
}
.dropdown-felt:has(.dropdown-list.open)::after { transform: translateY(-25%) rotate(-135deg); }
.dropdown-list {
    position: absolute; top: calc(100% + 4px); left: 0; right: 0;
    max-height: 260px; overflow-y: auto; display: none; z-index: 100;
    background: var(--bg-input, #fff);
    border: 1px solid var(--border-color, rgba(0, 0, 0, 0.1));
    border-radius: var(--radius-sm, 8px);
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.12);
}
.dropdown-list.open { display: block; }
.dropdown-option {
    padding: 11px 16px; cursor: pointer; font-size: 14px;
    color: var(--text-primary, #1c1c1e); transition: background 0.15s;
}
.dropdown-option:hover { background: var(--accent-light, rgba(10, 132, 255, 0.12)); }
.dropdown-option.selected { background: var(--accent, #0a84ff); color: #fff; }
.dropdown-option.disabled { opacity: 0.4; cursor: not-allowed; }
.dropdown-option.skjult { display: none; }
.dropdown-option p, .dropdown-option h1, .dropdown-option h2, .dropdown-option h3 { margin: 0; font-size: inherit; }
.dropdown-tom {
    padding: 12px 16px; font-size: 13px; font-style: italic; text-align: center;
    color: var(--text-secondary, #6e6e73);
}
.valgte-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.valgte-chips:empty { margin-top: 0; }
.dropdown-chip {
    display: flex; align-items: center; gap: 6px; padding: 6px 14px;
    border-radius: 20px; font-size: 0.88em; font-weight: 500;
    background: var(--accent-light, rgba(10, 132, 255, 0.12));
    color: var(--accent, #0a84ff);
    border: 1px solid rgba(10, 132, 255, 0.2);
}
.dropdown-chip-fjern {
    cursor: pointer; font-weight: 700; font-size: 1.1em; opacity: 0.6;
    background: none; border: 0; color: inherit; padding: 0; line-height: 1;
}
.dropdown-chip-fjern:hover { opacity: 1; }
.dropdown-verktoy { display: flex; gap: 8px; margin-top: 8px; }
.dropdown-verktoy button {
    padding: 4px 10px; font-size: 12px; cursor: pointer;
    border: 1px solid var(--border-color, rgba(0, 0, 0, 0.1));
    border-radius: 4px; background: var(--bg-input, #fff);
    color: var(--text-primary, #1c1c1e);
}
.dropdown-verktoy button:disabled { opacity: 0.45; cursor: default; }
.dropdown-info { margin-top: 6px; font-size: 12px; color: var(--text-secondary, #6e6e73); }
`;
    document.head.appendChild(stil);
}

function _lagFlervalgDropdown(felt, feltId, initialSvar = []) {
    _sikreDropdownStil();

    const valgListe = felt.Valg || [];
    const verdiAv = (valg) => String(valg.Verdi ?? valg.Tekst);
    const tekstFor = (v) => {
        const t = valgListe.find(x => verdiAv(x) === String(v));
        return t ? (t.Tekst ?? String(v)) : String(v);
    };
    // MerkAlle opphever grensa — det er meningsløst å tilby «Merk alle» og
    // samtidig stoppe på et tak. Samme regel som i referanse-appen.
    const maks = felt.MerkAlle ? Infinity : Math.max(1, Number(felt.Max_valg) || 1);

    const container = document.createElement('div');
    container.className = 'dropdown-container';
    container.dataset.feltId = feltId;

    // Behold kun verdier som fortsatt finnes i valglista — Valg kan ha endret
    // seg siden svaret ble lagret (FasteData er dynamisk)
    const gyldige = new Set(valgListe.map(verdiAv));
    container._valgte = (Array.isArray(initialSvar) ? initialSvar : [initialSvar])
        .filter(v => v !== '' && v != null)
        .map(String)
        .filter(v => gyldige.has(v));

    const feltboks = document.createElement('div');
    feltboks.className = 'dropdown-felt';

    const sok = document.createElement('input');
    sok.type = 'text';
    sok.className = 'dropdown-search';
    sok.id = `${feltId}-sok`;
    sok.autocomplete = 'off';
    sok.placeholder = 'Velg fra listen…';
    sok.setAttribute('role', 'combobox');
    sok.setAttribute('aria-expanded', 'false');

    const liste = document.createElement('div');
    liste.className = 'dropdown-list';
    liste.setAttribute('role', 'listbox');

    feltboks.append(sok, liste);
    container.appendChild(feltboks);

    if (valgListe.length === 0) {
        const tom = document.createElement('div');
        tom.className = 'dropdown-tom';
        tom.textContent = 'Ingen alternativer er definert';
        liste.appendChild(tom);
        sok.placeholder = '(Ingen alternativer)';
        sok.disabled = true;
    }

    const opsjoner = valgListe.map(valg => {
        const v = verdiAv(valg);
        const o = document.createElement('div');
        o.className = 'dropdown-option';
        // En oppslagsliste med Markdown-mal har `Visning` (ønsket 07.12.2026).
        // Bare her i lista: søket, chipsen og det som lagres bruker Tekst og
        // Verdi. parseMarkdown escaper all HTML før den formaterer.
        if (valg.Visning) o.innerHTML = parseMarkdown(String(valg.Visning));
        else o.textContent = valg.Tekst ?? v;
        o.dataset.value = v;
        o.setAttribute('role', 'option');
        // Uten dette rekker blur å lukke lista før klikket registreres
        o.addEventListener('mousedown', (e) => e.preventDefault());
        o.addEventListener('click', () => velg(v));
        liste.appendChild(o);
        return o;
    });

    // Verktøyraden kommer automatisk når lista er lang nok til at det blir
    // tungvint å klikke seg gjennom den, i tillegg til når skjemaskaperen har
    // krysset av for MerkAlle. Grensa er lav med vilje: under seks valg ser man
    // hele lista, og knappene er mer støy enn hjelp.
    const AUTO_VERKTOY_FRA = 6;
    // «Velg alle» gir bare mening når alt faktisk kan velges. Et felt med
    // Max_valg = 3 og ti alternativer får derfor bare «Opphev alle» — maks er
    // Infinity når MerkAlle er satt, så det tilfellet dekkes av samme test.
    const kanVelgeAlle = maks >= valgListe.length;
    const visVerktoy = maks > 1 && valgListe.length > 0
        && (felt.MerkAlle || valgListe.length >= AUTO_VERKTOY_FRA);

    let merkAlle = null;
    let fjernAlle = null;
    if (visVerktoy) {
        const verktoy = document.createElement('div');
        verktoy.className = 'dropdown-verktoy';
        if (kanVelgeAlle) {
            merkAlle = document.createElement('button');
            merkAlle.type = 'button';
            merkAlle.textContent = 'Velg alle';
            verktoy.appendChild(merkAlle);
        }
        fjernAlle = document.createElement('button');
        fjernAlle.type = 'button';
        fjernAlle.textContent = 'Opphev alle';
        verktoy.appendChild(fjernAlle);
        container.appendChild(verktoy);
    }

    const chips = document.createElement('div');
    chips.className = 'valgte-chips';
    container.appendChild(chips);

    const info = document.createElement('div');
    info.className = 'dropdown-info';
    if (maks > 1) container.appendChild(info);

    // ---- oppførsel ----

    function meldEndring() {
        // Kombiboksen er ikke et <select>, så ingen native change-hendelse
        // oppstår. Skjemaet lytter delegert på 'change' for å oppdatere
        // vilkår og re-hente avhengige FasteData-felt.
        container.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function velg(v) {
        const i = container._valgte.indexOf(v);
        if (i > -1) {
            container._valgte.splice(i, 1);
        } else if (maks === 1) {
            // Enkeltvalg: nytt valg erstatter det gamle. Å kreve at brukeren
            // først fjerner chipen ville vært unødig tungvint.
            container._valgte = [v];
            lukk();
        } else if (container._valgte.length < maks) {
            container._valgte.push(v);
        } else {
            return; // taket er nådd
        }
        tegn();
        meldEndring();
    }

    function apne() {
        if (sok.disabled) return;
        liste.classList.add('open');
        sok.setAttribute('aria-expanded', 'true');
    }

    function lukk() {
        liste.classList.remove('open');
        sok.setAttribute('aria-expanded', 'false');
        if (sok.value) { sok.value = ''; filtrer(); }
    }

    function filtrer() {
        const q = sok.value.trim().toLowerCase();
        for (const o of opsjoner) {
            o.classList.toggle('skjult', Boolean(q) && !o.textContent.toLowerCase().includes(q));
        }
    }

    function synlige() {
        return opsjoner.filter(o => !o.classList.contains('skjult'));
    }

    function tegn() {
        const fullt = container._valgte.length >= maks;
        for (const o of opsjoner) {
            const valgt = container._valgte.includes(o.dataset.value);
            o.classList.toggle('selected', valgt);
            o.setAttribute('aria-selected', valgt ? 'true' : 'false');
            // Ved enkeltvalg skal man kunne bytte, ikke låses fast
            o.classList.toggle('disabled', fullt && !valgt && maks > 1);
        }

        chips.textContent = '';
        for (const v of container._valgte) {
            const chip = document.createElement('span');
            chip.className = 'dropdown-chip';
            const t = document.createElement('span');
            t.textContent = tekstFor(v);
            const x = document.createElement('button');
            x.type = 'button';
            x.className = 'dropdown-chip-fjern';
            x.textContent = '×';
            x.setAttribute('aria-label', `Fjern ${tekstFor(v)}`);
            x.addEventListener('click', () => velg(v));
            chip.append(t, x);
            chips.appendChild(chip);
        }

        if (maks > 1) {
            info.textContent = maks === Infinity
                ? `${container._valgte.length} valgt`
                : `${container._valgte.length} av maks ${maks} valgt`;
        }
        if (merkAlle) merkAlle.disabled = container._valgte.length >= valgListe.length;
        if (fjernAlle) fjernAlle.disabled = container._valgte.length === 0;
    }

    sok.addEventListener('focus', apne);
    sok.addEventListener('click', apne);
    sok.addEventListener('input', () => { apne(); filtrer(); });
    // Kort forsinkelse så et klikk i lista rekker å bli registrert
    sok.addEventListener('blur', () => setTimeout(lukk, 150));
    sok.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { lukk(); return; }
        if (e.key === 'Enter') {
            // Uten dette ville Enter i et tekstfelt sendt inn skjemaet
            e.preventDefault();
            const kandidat = synlige().find(o => !o.classList.contains('disabled'));
            if (kandidat) velg(kandidat.dataset.value);
        }
    });

    if (merkAlle) {
        merkAlle.addEventListener('click', () => {
            // Med et aktivt søk merkes bare treffene — det er den lesningen som
            // stemmer med det brukeren faktisk ser i lista.
            const før = container._valgte.length;
            for (const o of synlige()) {
                const v = o.dataset.value;
                if (!container._valgte.includes(v)) container._valgte.push(v);
            }
            if (container._valgte.length === før) return;
            tegn();
            meldEndring();
        });
    }
    if (fjernAlle) {
        fjernAlle.addEventListener('click', () => {
            if (container._valgte.length === 0) return;
            container._valgte = [];
            tegn();
            meldEndring();
        });
    }

    tegn();
    return container;
}

/**
 * Opplasting-widget. State holdes på wrapper-elementet:
 *   _eksisterende: array av filnavn (fra initialSvar)
 *   _nyeFiler:     Map<filnavn, File> — filer som er valgt men ikke opplastet ennå
 *   _slettede:     Set<string> — eksisterende filnavn som skal slettes ved lagring
 *
 * Ved submit må kalleren kjøre `preSubmitOpplasting(feltEl, skjematypeId, skjemaId)`
 * for å opplaste/slette filer. Deretter returnerer hentSvarFraDom kombinert liste.
 */
function _lagOpplasting(felt, feltId, initialSvar) {
    const wrapper = document.createElement('div');
    wrapper.className = 'opplasting-wrapper';
    wrapper.dataset.feltId = feltId;
    wrapper.style.cssText = 'display: flex; flex-direction: column; gap: 8px;';

    const maxValg = Math.max(1, Number(felt.Max_valg) || 1);
    const tillatte = tillatteFiltyperFor(felt);

    // Init state
    const eksisterende = Array.isArray(initialSvar) ? initialSvar.filter(s => s && typeof s === 'string') : [];
    wrapper._eksisterende = [...eksisterende];
    wrapper._nyeFiler = new Map();
    wrapper._slettede = new Set();
    wrapper._maxValg = maxValg;

    const liste = document.createElement('div');
    liste.className = 'opplasting-liste';
    liste.style.cssText = 'display: flex; flex-direction: column; gap: 4px;';
    wrapper.appendChild(liste);

    const knapperad = document.createElement('div');
    knapperad.style.cssText = 'display: flex; gap: 8px; align-items: center; flex-wrap: wrap;';

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = maxValg > 1;
    fileInput.accept = tillatte.ext.join(',');
    fileInput.id = feltId;
    fileInput.name = feltId;
    fileInput.style.cssText = 'position: absolute; left: -9999px; opacity: 0;';

    const velgKnapp = document.createElement('button');
    velgKnapp.type = 'button';
    velgKnapp.className = 'knapp sekundær';
    velgKnapp.style.cssText = 'padding: 6px 14px; font-size: 13px;';
    velgKnapp.textContent = maxValg > 1 ? 'Velg filer…' : 'Velg fil…';
    velgKnapp.addEventListener('click', () => fileInput.click());

    const beskrivelse = document.createElement('small');
    beskrivelse.style.cssText = 'color: var(--text-secondary);';
    beskrivelse.textContent = `${tillatte.tekst || 'Ingen filtyper tillatt'} (maks ${maxValg} ${maxValg === 1 ? 'fil' : 'filer'})`;

    fileInput.addEventListener('change', () => {
        for (const fil of fileInput.files) {
            if (!filErTillatt(fil, tillatte)) {
                alert(`"${fil.name}" er ikke en tillatt filtype (${tillatte.tekst}).`);
                continue;
            }
            if (fil.size > MAX_FIL_STORRELSE) {
                alert(`"${fil.name}" er på ${formatStorrelse(fil.size)} — maks er ${formatStorrelse(MAX_FIL_STORRELSE)}`);
                continue;
            }
            // Håndhev antall: eksisterende (ikke-slettede) + valgte nye ≤ maxValg
            const nåværende = wrapper._eksisterende.filter(n => !wrapper._slettede.has(n)).length
                + wrapper._nyeFiler.size;
            if (nåværende >= maxValg) {
                alert(`Maks ${maxValg} ${maxValg === 1 ? 'fil' : 'filer'} tillatt for dette feltet.`);
                break;
            }
            wrapper._nyeFiler.set(fil.name, fil);
            wrapper._slettede.delete(fil.name); // hvis re-lagt til
        }
        fileInput.value = ''; // gjør at samme fil kan velges igjen
        _renderOpplastingListe(wrapper);
    });

    knapperad.appendChild(velgKnapp);
    knapperad.appendChild(fileInput);
    knapperad.appendChild(beskrivelse);
    wrapper.appendChild(knapperad);

    _renderOpplastingListe(wrapper);
    return wrapper;
}

function _renderOpplastingListe(wrapper) {
    const liste = wrapper.querySelector('.opplasting-liste');
    liste.innerHTML = '';
    const rader = [];

    // Eksisterende filer (evt. markert for sletting)
    for (const filnavn of wrapper._eksisterende) {
        const erSlettet = wrapper._slettede.has(filnavn);
        rader.push({ navn: filnavn, ny: false, slettet: erSlettet });
    }
    // Nye filer valgt i denne økten
    for (const [navn] of wrapper._nyeFiler) {
        rader.push({ navn, ny: true, slettet: false });
    }

    if (rader.length === 0) {
        const tom = document.createElement('div');
        tom.style.cssText = 'color: var(--text-secondary, #666); font-size: 13px; font-style: italic;';
        tom.textContent = 'Ingen vedlegg';
        liste.appendChild(tom);
        return;
    }

    for (const rad of rader) {
        const el = document.createElement('div');
        el.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 6px 10px; border: 1px solid var(--input-border, #ccc); border-radius: 6px; font-size: 13px;';
        if (rad.slettet) el.style.opacity = '0.5';

        const ikon = document.createElement('span');
        ikon.textContent = rad.ny ? '📎' : '📄';
        el.appendChild(ikon);

        const navn = document.createElement('span');
        navn.style.cssText = 'flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
        navn.textContent = rad.navn + (rad.ny ? ' (ny)' : '') + (rad.slettet ? ' — vil slettes' : '');
        el.appendChild(navn);

        const knapp = document.createElement('button');
        knapp.type = 'button';
        knapp.style.cssText = 'padding: 2px 8px; font-size: 12px; border: 1px solid var(--danger, #ff3b30); background: transparent; color: var(--danger, #ff3b30); border-radius: 4px; cursor: pointer;';

        if (rad.ny) {
            knapp.textContent = 'Fjern';
            knapp.addEventListener('click', () => {
                wrapper._nyeFiler.delete(rad.navn);
                _renderOpplastingListe(wrapper);
            });
        } else if (rad.slettet) {
            knapp.textContent = 'Angre';
            knapp.style.borderColor = 'var(--accent, #0a84ff)';
            knapp.style.color = 'var(--accent, #0a84ff)';
            knapp.addEventListener('click', () => {
                wrapper._slettede.delete(rad.navn);
                _renderOpplastingListe(wrapper);
            });
        } else {
            knapp.textContent = 'Slett';
            knapp.addEventListener('click', () => {
                wrapper._slettede.add(rad.navn);
                _renderOpplastingListe(wrapper);
            });
        }
        el.appendChild(knapp);
        liste.appendChild(el);
    }
}

/**
 * Opplast nye filer og slett merkede filer for ett Opplasting-felt.
 * Må kalles av sidene FØR de sender skjemaet, når Skjema_id er kjent.
 *
 * @param {HTMLElement} feltEl — .felt-wrapperen som inneholder Opplasting-widgeten
 * @param {string} skjematypeId
 * @param {string} skjemaId
 * @returns {Promise<void>}
 */
export async function preSubmitOpplasting(feltEl, skjematypeId, skjemaId) {
    const wrapper = feltEl.querySelector('.opplasting-wrapper');
    if (!wrapper) return;

    // Slett merkede først
    for (const filnavn of wrapper._slettede) {
        try {
            await fetch(`/api/vedlegg-fil/${encodeURIComponent(skjematypeId)}/${encodeURIComponent(skjemaId)}/${encodeURIComponent(filnavn)}`, {
                method: 'DELETE',
                headers: api.headere()
            });
        } catch (_) { /* ignorer enkeltfeil, best-effort */ }
    }
    // Fjern slettede fra eksisterende-listen
    wrapper._eksisterende = wrapper._eksisterende.filter(f => !wrapper._slettede.has(f));
    wrapper._slettede.clear();

    // Opplast nye
    const nyeNavn = [];
    for (const [filnavn, fil] of wrapper._nyeFiler) {
        const formData = new FormData();
        formData.append('fil', fil, filnavn);
        // Headerne fra API-klienten: en ekstern innsender er ikke innlogget,
        // og tokenet hens (OTP, utsending eller sak-lenke) ligger der.
        // Content-Type settes ikke — nettleseren lager grensen for FormData.
        const resp = await fetch(`/api/vedlegg/${encodeURIComponent(skjematypeId)}/${encodeURIComponent(skjemaId)}`, {
            method: 'POST',
            headers: api.headere(),
            body: formData
        });
        if (!resp.ok) {
            const feil = await resp.text();
            throw new Error(`Kunne ikke laste opp "${filnavn}": ${feil}`);
        }
        const data = await resp.json();
        nyeNavn.push(data.filnavn);
    }
    // Merge til eksisterende og tøm nye-lista
    wrapper._eksisterende = [...wrapper._eksisterende, ...nyeNavn];
    wrapper._nyeFiler.clear();
    _renderOpplastingListe(wrapper);
}

/**
 * Nedlasting for den som ikke er innlogget.
 *
 * En vanlig lenke sender cookien, ikke headere. Er brukeren innlogget, er det
 * nok, og lenka får gå som før. Har API-klienten et token (ekstern innsender),
 * hentes fila med det og lagres fra en blob — ellers svarer API-et 401.
 */
async function lastNedMedToken(e, url, filnavn) {
    const headere = api.headere();
    if (Object.keys(headere).length === 0) return;
    e.preventDefault();
    try {
        const r = await fetch(url, { headers: headere });
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        const blobUrl = URL.createObjectURL(await r.blob());
        const ned = document.createElement('a');
        ned.href = blobUrl;
        ned.download = filnavn;
        document.body.appendChild(ned);
        ned.click();
        ned.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (feil) {
        alert(`Kunne ikke laste ned «${filnavn}»: ${feil.message}`);
    }
}

function _byggVedleggsVisning(svar, ctx) {
    const boks = document.createElement('div');
    boks.className = 'felt-svar';
    if (!Array.isArray(svar) || svar.length === 0) {
        boks.classList.add('tomt');
        boks.textContent = '(ingen vedlegg)';
        return boks;
    }
    if (!ctx?.skjematypeId || !ctx?.skjemaId) {
        // Uten kontekst kan vi ikke lage nedlastingslenker — bare vis navn
        boks.textContent = svar.filter(Boolean).join(', ');
        return boks;
    }
    boks.style.display = 'flex';
    boks.style.flexDirection = 'column';
    boks.style.gap = '4px';
    for (const filnavn of svar) {
        if (!filnavn) continue;
        const a = document.createElement('a');
        a.href = `/api/vedlegg-fil/${encodeURIComponent(ctx.skjematypeId)}/${encodeURIComponent(ctx.skjemaId)}/${encodeURIComponent(filnavn)}`;
        a.textContent = `📄 ${filnavn}`;
        a.style.color = 'var(--accent, #0a84ff)';
        a.style.textDecoration = 'none';
        a.addEventListener('click', (e) => lastNedMedToken(e, a.href, filnavn));
        boks.appendChild(a);
    }
    return boks;
}

function _lagUkjentType(type) {
    const p = document.createElement('p');
    p.style.color = 'var(--text-secondary)';
    p.style.fontStyle = 'italic';
    p.textContent = `[Felttypen "${type}" er ikke støttet]`;
    return p;
}

// ==================== DELSKJEMA ====================
//
// Linjene vises som en tabell i skjemaet, og hver linje fylles ut i en
// dialog med delskjemaets felt. Formen og reglene står i js/delskjema.js.
// Dialogen tegner feltene med byggEditWidget og leser dem med
// hentSvarFraDom, så et felt i en linje oppfører seg som det samme feltet
// ellers i skjemaet. Ingen egen fane: linjene er en del av skjemaet og
// lagres i samme utkast.

const DELSKJEMA_STIL_ID = 'delskjema-stil';
function _sikreDelskjemaStil() {
    if (document.getElementById(DELSKJEMA_STIL_ID)) return;
    const stil = document.createElement('style');
    stil.id = DELSKJEMA_STIL_ID;
    stil.textContent = `
.delskjema-wrapper { display: flex; flex-direction: column; gap: 8px; }
.delskjema-rull { overflow-x: auto; }
.delskjema-tabell { width: 100%; border-collapse: collapse; font-size: 14px; }
.delskjema-tabell th, .delskjema-tabell td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border-color, rgba(0,0,0,0.08)); vertical-align: top; }
.delskjema-tabell th { font-size: 12px; color: var(--text-secondary, #6e6e73); font-weight: 600; }
.delskjema-tabell td.nr { color: var(--text-secondary, #6e6e73); width: 28px; }
.delskjema-tabell td.handlinger { white-space: nowrap; text-align: right; }
/* Smal skjerm: knappene stables, så navnet står synlig uten sideveis rulling. */
@media (max-width: 600px) {
    .delskjema-tabell td.handlinger { white-space: normal; width: 1%; }
    .delskjema-tabell td.handlinger button { display: block; width: 100%; margin: 0 0 4px; }
}
.delskjema-tabell button, .delskjema-knapp {
    border: 1px solid var(--accent, #0a84ff); background: transparent; color: var(--accent, #0a84ff);
    border-radius: 8px; padding: 4px 10px; font-size: 13px; cursor: pointer; margin-left: 4px;
}
.delskjema-tabell button.slett { border-color: var(--error, #d70015); color: var(--error, #d70015); }
.delskjema-knapp.primær { background: var(--accent, #0a84ff); color: #fff; }
.delskjema-knapp:disabled { opacity: 0.45; cursor: default; }
.delskjema-info { font-size: 12px; color: var(--text-secondary, #6e6e73); }
.delskjema-dialog-bakgrunn {
    position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 1000;
    display: flex; align-items: flex-start; justify-content: center; overflow-y: auto; padding: 24px 12px;
}
.delskjema-dialog {
    background: var(--bg-input, #fff); color: var(--text-primary, #1c1c1e);
    border-radius: 16px; padding: 20px; width: 100%; max-width: 640px;
    box-shadow: 0 10px 40px rgba(0,0,0,0.3);
}
.delskjema-dialog h3 { margin: 0 0 12px; }
.delskjema-dialog .felt { margin-bottom: 14px; }
.delskjema-dialog .felt-label { display: block; font-weight: 600; margin-bottom: 6px; }
.delskjema-dialog .felt-feilmelding { color: var(--error, #d70015); font-size: 13px; margin-top: 4px; }
.delskjema-dialog .knapper { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; margin-top: 8px; }
`;
    document.head.appendChild(stil);
}

/** Teksten for ett felt i en linje, som i resten av skjemaet. */
function _delskjemaFeltTekst(f, liste) {
    const verdier = (liste || []).filter(v => v !== '' && v != null);
    if (verdier.length === 0) return '';
    if (f.Type === 'Postnummer') return verdier.slice(0, 2).join(' ');
    return verdier.map(v => formatSvarVerdi(f, v)).join(', ');
}

/** Hvor mange kolonner tabellen i skjemaet viser. Dialogen har alle. */
const DELSKJEMA_KOLONNER = 3;

function _lagDelskjema(felt, feltId, initialSvar) {
    _sikreDelskjemaStil();
    const wrapper = document.createElement('div');
    wrapper.className = 'delskjema-wrapper';
    wrapper.dataset.feltId = feltId;
    wrapper._linjer = (initialSvar || []).map(delskjema.svarTilLinje);

    const felter = delskjema.svarfelter(felt);
    const navn = felt.Delskjema?.Navn || 'linje';
    const { min, maks } = delskjema.grenser(felt);

    if (felter.length === 0) {
        const p = document.createElement('p');
        p.className = 'delskjema-info';
        p.textContent = 'Delskjemaet har ingen felt. Skjemaskaperen må velge et delskjema i editoren.';
        wrapper.append(p);
        return wrapper;
    }

    const rull = document.createElement('div');
    rull.className = 'delskjema-rull';
    const leggTil = document.createElement('button');
    leggTil.type = 'button';
    leggTil.className = 'delskjema-knapp';
    leggTil.textContent = `+ Legg til ${navn}`;
    const info = document.createElement('div');
    info.className = 'delskjema-info';
    wrapper.append(rull, leggTil, info);

    const endret = () => {
        tegn();
        wrapper.dispatchEvent(new Event('change', { bubbles: true }));
    };

    function tegn() {
        rull.replaceChildren();
        const linjer = wrapper._linjer;
        if (linjer.length > 0) {
            const tabell = document.createElement('table');
            tabell.className = 'delskjema-tabell';
            const kol = felter.slice(0, DELSKJEMA_KOLONNER);
            const thead = document.createElement('thead');
            const hr = document.createElement('tr');
            for (const t of ['', ...kol.map(f => f.Tekst?.Verdi || ''), '']) {
                const th = document.createElement('th');
                th.textContent = t;
                hr.append(th);
            }
            thead.append(hr);
            const tbody = document.createElement('tbody');
            linjer.forEach((linje, i) => {
                const tr = document.createElement('tr');
                const nr = document.createElement('td');
                nr.className = 'nr';
                nr.textContent = `${i + 1}.`;
                tr.append(nr);
                // En linje som ikke kan leses (kryptert, eller tekst fra før
                // feltet var et delskjema) vises som den er, over alle
                // kolonnene. Den kan slettes, men ikke endres: dialogen ville
                // lagret den tom.
                const ulesbar = linje._rå !== undefined;
                if (ulesbar) {
                    const td = document.createElement('td');
                    td.colSpan = Math.max(1, kol.length);
                    td.textContent = linje._rå;
                    tr.append(td);
                } else {
                    for (const f of kol) {
                        const td = document.createElement('td');
                        td.textContent = delskjema.feltTekst(f, linje, _delskjemaFeltTekst);
                        tr.append(td);
                    }
                }
                const h = document.createElement('td');
                h.className = 'handlinger';
                const knapp = (tekst, klasse, tittel, fn) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.textContent = tekst;
                    b.title = tittel;
                    if (klasse) b.className = klasse;
                    b.onclick = fn;
                    return b;
                };
                if (!ulesbar) h.append(
                    knapp('Endre', '', `Endre ${navn} ${i + 1}`, () => apne(i)),
                    knapp('Kopier', '', `Ny ${navn} med de samme svarene`, () => {
                        if (wrapper._linjer.length >= maks) return;
                        wrapper._linjer.splice(i + 1, 0, JSON.parse(JSON.stringify(linje)));
                        endret();
                    }));
                h.append(
                    knapp('Slett', 'slett', `Slett ${navn} ${i + 1}`, () => {
                        if (!confirm(`Slette ${navn} ${i + 1}?`)) return;
                        wrapper._linjer.splice(i, 1);
                        endret();
                    })
                );
                tr.append(h);
                tbody.append(tr);
            });
            tabell.append(thead, tbody);
            rull.append(tabell);
        }
        leggTil.disabled = linjer.length >= maks;
        info.textContent = `${linjer.length} ${linjer.length === 1 ? 'linje' : 'linjer'}`
            + (min > 0 ? `, minst ${min}` : '') + `, maks ${maks}.`
            + (felter.length > DELSKJEMA_KOLONNER ? ` Tabellen viser de ${DELSKJEMA_KOLONNER} første feltene; «Endre» viser alle.` : '');
    }

    /** Dialogen for linje `indeks`, eller en ny linje når indeks er null. */
    function apne(indeks) {
        const ny = indeks === null;
        const linje = ny ? {} : wrapper._linjer[indeks];
        const bakgrunn = document.createElement('div');
        bakgrunn.className = 'delskjema-dialog-bakgrunn';
        const dialog = document.createElement('div');
        dialog.className = 'delskjema-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        const h = document.createElement('h3');
        h.textContent = ny ? `Ny ${navn}` : `${navn[0].toUpperCase()}${navn.slice(1)} ${indeks + 1}`;
        dialog.append(h);

        const delId = (f) => `${feltId}-l-${f.Nokkel}`;
        const feilEl = new Map();
        for (const f of (felt.Delskjema?.Felter || [])) {
            const d = document.createElement('div');
            d.className = 'felt';
            if (f.Type !== 'Informasjon') {
                const label = document.createElement('label');
                label.className = 'felt-label';
                label.htmlFor = delId(f);
                label.innerHTML = `${renderTekstInline(f.Tekst)}${f.Obligatorisk ? ' <span class="oblig-markering">*</span>' : ''}`;
                d.append(label);
                if (f.Undertittel?.Verdi) {
                    const u = document.createElement('div');
                    u.className = 'felt-undertittel';
                    u.innerHTML = renderTekstInline(f.Undertittel);
                    d.append(u);
                }
            }
            d.append(byggEditWidget(f, delId(f), linje[f.Nokkel] || []));
            const fe = document.createElement('div');
            fe.className = 'felt-feilmelding';
            d.append(fe);
            feilEl.set(f.Nokkel, fe);
            dialog.append(d);
        }

        const lukk = () => { bakgrunn.remove(); document.removeEventListener('keydown', esc); leggTil.focus(); };
        const esc = (e) => { if (e.key === 'Escape') lukk(); };
        document.addEventListener('keydown', esc);

        /** Les og kontroller dialogen. Gir linja, eller null ved feil. */
        const les = () => {
            const ut = {};
            const tekster = {};
            let ok = true;
            for (const f of felter) {
                const svar = hentSvarFraDom(delId(f), f.Type);
                const r = valider(f, svar);
                feilEl.get(f.Nokkel).textContent = r.ok ? '' : (r.feilmelding || 'Ugyldig verdi');
                if (!r.ok) ok = false;
                ut[f.Nokkel] = svar;
                // Teksten som ble valgt, som SvarTekst for skjemaets egne felt.
                const t = svarTekstFor(f, svar);
                if (t) tekster[f.Nokkel] = t;
            }
            ut[delskjema.TEKSTER] = tekster;
            return ok ? JSON.parse(delskjema.linjeTilSvar(ut)) : null;
        };
        const lagre = (ogNy) => {
            const ut = les();
            if (!ut) return;
            if (ny) wrapper._linjer.push(ut);
            else wrapper._linjer[indeks] = ut;
            lukk();
            endret();
            if (ogNy && wrapper._linjer.length < maks) apne(null);
        };

        const knapper = document.createElement('div');
        knapper.className = 'knapper';
        const b = (tekst, klasse, fn) => {
            const k = document.createElement('button');
            k.type = 'button';
            k.className = `delskjema-knapp ${klasse}`;
            k.textContent = tekst;
            k.onclick = fn;
            return k;
        };
        knapper.append(b('Avbryt', '', lukk));
        if (ny && wrapper._linjer.length + 1 < maks) knapper.append(b(`Lagre og legg til ny`, '', () => lagre(true)));
        knapper.append(b(ny ? `Legg til` : 'Lagre', 'primær', () => lagre(false)));
        dialog.append(knapper);
        bakgrunn.append(dialog);
        bakgrunn.addEventListener('mousedown', (e) => { if (e.target === bakgrunn) lukk(); });
        document.body.append(bakgrunn);
        dialog.querySelector('input, select, textarea, button')?.focus();
    }

    leggTil.onclick = () => apne(null);
    tegn();
    return wrapper;
}

// ==================== READONLY VISNING ====================

/**
 * Bygger read-only visning av felt + svar.
 * Returnerer HTMLElement (typisk div med felt-svar-boks).
 */
/**
 * @param {object} felt — feltdefinisjon
 * @param {array}  svar — svar-array (Opplasting krever ekstra kontekst — bruk byggReadonlyVisningOpplasting)
 * @param {object} [ctx] — { skjematypeId, skjemaId } for Opplasting-type
 */
export function byggReadonlyVisning(felt, svar = [], ctx = null, svarTekst = null) {
    if (felt.Type === 'Informasjon') {
        return _lagInformasjon(felt);
    }

    // Opplasting: bygg lenker (krever ctx)
    if (felt.Type === 'Opplasting') {
        return _byggVedleggsVisning(svar, ctx);
    }

    const svarEl = document.createElement('div');
    svarEl.className = 'felt-svar';

    if (felt.Type === 'Delskjema') return _delskjemaVisning(felt, svar, svarEl);

    // Sted: navnet, posisjonen og en kartlenke. Formen står i js/sted.js.
    if (felt.Type === 'Sted' && Array.isArray(svar) && (svar[0] || svar[1])) {
        const [navnS = '', lat = '', lon = '', acc = '', mgrs = ''] = svar;
        if (navnS) {
            const n = document.createElement('div');
            n.textContent = navnS;
            svarEl.append(n);
        }
        if (lat && lon) {
            const p = document.createElement('div');
            p.style.cssText = 'font-size: 0.9em; color: var(--text-secondary);';
            const deler = [`${lat}, ${lon}`];
            if (mgrs) deler.push(`MGRS ${mgrs}`);
            if (acc) deler.push(`±${acc} m`);
            p.append(document.createTextNode(deler.join(' · ') + ' · '));
            const a = document.createElement('a');
            a.href = kartlenke(lat, lon);
            a.target = '_blank';
            a.rel = 'noopener';
            a.textContent = 'Vis i kart';
            p.append(a);
            svarEl.append(p);
        }
        return svarEl;
    }

    // Postnummer lagres som [postnr, poststed] — vis begge sammen
    if (felt.Type === 'Postnummer' && Array.isArray(svar) && svar.length >= 1 && svar[0]) {
        svarEl.textContent = `${svar[0]}${svar[1] ? ' ' + svar[1] : ''}`;
        return svarEl;
    }

    // Lagret visningstekst vinner over råverdien: en klasse er lagret som
    // FS-nøkkelen "FHSBA|22H|A" og en person som UPN, mens skjemaet skal vise
    // det innsenderen faktisk valgte i nedtrekket.
    const vis = (v, i) => {
        const t = Array.isArray(svarTekst) ? svarTekst[i] : null;
        return t ? String(t) : formatSvarVerdi(felt, v);
    };

    if (!svar || svar.length === 0 || (svar.length === 1 && svar[0] === '')) {
        svarEl.classList.add('tomt');
        svarEl.textContent = '(ikke besvart)';
    } else if (svar.length === 1) {
        svarEl.textContent = vis(svar[0], 0);
    } else {
        const ul = document.createElement('ul');
        svar.forEach((v, i) => {
            const li = document.createElement('li');
            li.textContent = vis(v, i);
            ul.appendChild(li);
        });
        svarEl.appendChild(ul);
    }
    return svarEl;
}

/** Linjene i et delskjema som tabell, med alle feltene. */
function _delskjemaVisning(felt, svar, svarEl) {
    const linjer = (Array.isArray(svar) ? svar : []).filter(x => x !== '').map(delskjema.svarTilLinje);
    if (linjer.length === 0) {
        svarEl.classList.add('tomt');
        svarEl.textContent = '(ikke besvart)';
        return svarEl;
    }
    _sikreDelskjemaStil();
    const felter = delskjema.svarfelter(felt);
    const rull = document.createElement('div');
    rull.className = 'delskjema-rull';
    const tabell = document.createElement('table');
    tabell.className = 'delskjema-tabell';
    const hr = document.createElement('tr');
    for (const t of ['', ...felter.map(f => f.Tekst?.Verdi || '')]) {
        const th = document.createElement('th');
        th.textContent = t;
        hr.append(th);
    }
    const thead = document.createElement('thead');
    thead.append(hr);
    const tbody = document.createElement('tbody');
    linjer.forEach((linje, i) => {
        const tr = document.createElement('tr');
        const nr = document.createElement('td');
        nr.className = 'nr';
        nr.textContent = `${i + 1}.`;
        tr.append(nr);
        if (linje._rå !== undefined) {
            const td = document.createElement('td');
            td.colSpan = Math.max(1, felter.length);
            td.textContent = linje._rå;
            tr.append(td);
        } else {
            for (const f of felter) {
                const td = document.createElement('td');
                td.textContent = delskjema.feltTekst(f, linje, _delskjemaFeltTekst);
                tr.append(td);
            }
        }
        tbody.append(tr);
    });
    tabell.append(thead, tbody);
    rull.append(tabell);
    svarEl.append(rull);
    return svarEl;
}

/**
 * Formatterer én svar-verdi som lesbar tekst.
 */
export function formatSvarVerdi(felt, verdi) {
    if (verdi === null || verdi === undefined || verdi === '') return '';
    const s = String(verdi);
    switch (felt.Type) {
        case 'Skala':
            if (Array.isArray(felt.Valg)) {
                const treff = felt.Valg.find(v => String(v.Valg_nr) === s || v.Tekst === s);
                if (treff) return treff.Tekst;
            }
            return s;
        case 'Dato': return _formatterDato(s);
        case 'Tidspunkt': return _formatterTid(s);
        case 'Valuta': return _formatterValuta(s);
        case 'Fodselsnummer': return _formatterFodselsnummer(s);
        case 'Kontonummer': return _formatterKontonummer(s);
        // Valglister lagrer Verdi (kode/UPN) og viser Tekst. Slår opp i
        // valglista når den er tilgjengelig — dekker skjemaer lagret før
        // SvarTekst ble innført, så lenge valgene fortsatt kan hentes.
        default: return _tekstFraValg(felt, s) ?? s;
    }
}

/**
 * Visningsteksten for én verdi i feltets valgliste, eller null når verdien
 * ikke finnes der. Valg er enten strenger (statiske alternativer) eller
 * { Tekst, Verdi }-objekter (FasteData).
 */
function _tekstFraValg(felt, verdi) {
    if (!Array.isArray(felt?.Valg) || felt.Valg.length === 0) return null;
    const s = String(verdi);
    for (const v of felt.Valg) {
        if (v == null) continue;
        if (typeof v === 'string') {
            if (v === s) return v;
            continue;
        }
        if (String(v.Verdi ?? v.Tekst ?? '') === s) return String(v.Tekst ?? s);
    }
    return null;
}

/**
 * Visningstekstene for et svar, til lagring sammen med verdiene.
 *
 * Returnerer null når feltet ikke har valgliste, eller når teksten uansett er
 * lik verdien — da er det ingenting å ta vare på. Kalles ved innsending, mens
 * valglista fortsatt er den innsenderen så: FS-data og roller endrer seg, og
 * arkivet skal vise det som faktisk ble valgt.
 */
export function svarTekstFor(felt, svar = []) {
    if (!Array.isArray(svar) || svar.length === 0) return null;
    // Sted: lesbar tekst for PDF og register (js/sted.js).
    if (felt?.Type === 'Sted') return stedTekst(svar);
    // Delskjema: én lesbar tekst per linje, «1. Navn: Ola; Dato: 01.03.2026».
    // Den er det PDF, datauttrekk og register viser (js/delskjema.js).
    if (felt?.Type === 'Delskjema') {
        return svar.map((s, i) => `${i + 1}. ${delskjema.linjeTekst(felt, delskjema.svarTilLinje(s), _delskjemaFeltTekst)}`);
    }
    const tekster = svar.map(v => _tekstFraValg(felt, v) ?? '');
    return tekster.some((t, i) => t && t !== String(svar[i])) ? tekster : null;
}

function _formatterDato(iso) {
    // Input er YYYY-MM-DD; vis som DD.MM.YYYY
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}
function _formatterTid(hhmm) {
    // Input er HH:MM
    return hhmm;
}
function _formatterValuta(v) {
    const n = Number(v);
    if (isNaN(n)) return String(v);
    return 'kr ' + n.toLocaleString('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function _formatterFodselsnummer(v) {
    const rensa = String(v).replace(/\D/g, '');
    if (rensa.length !== 11) return v;
    return rensa.slice(0, 6) + ' ' + rensa.slice(6);
}
function _formatterKontonummer(v) {
    const rensa = String(v).replace(/\D/g, '');
    if (rensa.length !== 11) return v;
    return rensa.slice(0, 4) + '.' + rensa.slice(4, 6) + '.' + rensa.slice(6);
}

// ==================== SAMLE SVAR FRA DOM ====================

/**
 * Henter felt-verdi fra DOM. Returnerer alltid array av strings.
 * Kontonummer og Fødselsnummer renses for ikke-siffer.
 */
export function hentSvarFraDom(feltId, type) {
    if (type === 'Innsenderdata') {
        // Bare til vilkår og visning mens skjemaet fylles ut. Serveren
        // overskriver svaret ved lagring.
        const boks = document.querySelector(`.innsenderdata[data-felt-id="${feltId}"]`);
        return boks ? [...(boks._verdier || [])] : [];
    }
    if (type === 'Delskjema') {
        const wrap = document.querySelector(`.delskjema-wrapper[data-felt-id="${feltId}"]`);
        return wrap ? (wrap._linjer || []).map(delskjema.linjeTilSvar) : [];
    }
    if (type === 'Flervalg-knapper') {
        const checked = document.querySelectorAll(`input[name="${feltId}[]"]:checked`);
        return Array.from(checked).map(cb => cb.value);
    }
    if (type === 'Flervalg-dropdown') {
        // Kombiboks — state ligger på wrapperen, ikke i et <select>.
        const wrap = document.querySelector(`.dropdown-container[data-felt-id="${feltId}"]`);
        return wrap ? [...(wrap._valgte || [])] : [];
    }
    if (type === 'Skala') {
        const valgt = document.querySelector(`input[name="${feltId}"]:checked`);
        return valgt ? [valgt.value] : [];
    }
    if (type === 'Sted') {
        // [navn, breddegrad, lengdegrad, nøyaktighet, mgrs] — se js/sted.js.
        // Koordinater som ikke lar seg tolke, legges i [1] som de står, så
        // valideringen kan si fra i stedet for at de forsvinner i stillhet.
        const wrap = document.querySelector(`.sted-wrapper[data-felt-id="${feltId}"]`);
        const navnEl = document.getElementById(feltId);
        const koordEl = document.getElementById(`${feltId}-koord`);
        if (!navnEl) return [];
        const raaKoord = (koordEl?.value || '').trim();
        const p = tolkKoordinater(raaKoord);
        if (raaKoord && !p) return [navnEl.value.trim(), raaKoord, '', '', ''];
        return stedSvar({ navn: navnEl.value, lat: p?.lat, lon: p?.lon, noyaktighet: wrap?._noyaktighet ?? null });
    }
    if (type === 'Postnummer') {
        // Postnummer lagres som [postnr, poststed] fra dataset — gyldig kun etter valg fra dropdown
        const el = document.getElementById(feltId);
        if (!el) return [];
        const pnr = (el.dataset.postnr || '').trim();
        const pst = (el.dataset.poststed || '').trim();
        return pnr ? [pnr, pst] : [];
    }
    if (type === 'Opplasting') {
        // Union: allerede opplastede (minus slettede) + nyvalgte (ikke opplastet ennå).
        // Nødvendig for validering FØR preSubmitOpplasting kjører (obligatorisk-sjekk).
        const wrapper = document.querySelector(`.opplasting-wrapper[data-felt-id="${feltId}"]`);
        if (!wrapper) return [];
        const eksist = (wrapper._eksisterende || []).filter(n => !(wrapper._slettede || new Set()).has(n));
        const nye = wrapper._nyeFiler ? [...wrapper._nyeFiler.keys()] : [];
        return [...eksist, ...nye];
    }
    const el = document.getElementById(feltId);
    if (!el) return [];
    let v = el.value;
    if (v === '' || v == null) return [];
    if (type === 'Fodselsnummer' || type === 'Kontonummer') {
        v = String(v).replace(/\D/g, '');
    }
    return [String(v)];
}

// ==================== VALIDERING ====================

/**
 * Validerer felt-svar. Returnerer { ok: true } eller { ok: false, feilmelding: string }.
 *
 * Tre lag, i denne rekkefølgen:
 *
 *   1. Obligatorisk — er feltet tomt?
 *   2. Felttypen — e-post, fødselsnummer, kontonummer, postnummer, tall
 *      med `Min_verdi`/`Max_verdi`.
 *   3. `felt.Validering` — vilkår i DNF-form, som kan sammenligne mot ANDRE
 *      felter og mot dagens dato. Krever `ctx`.
 *
 * Rekkefølgen er ikke tilfeldig: et felt som ikke er en gyldig dato skal si
 * nettopp det, ikke «sluttdato må være etter startdato».
 *
 * `ctx` er { seksjoner, behandling, idag } og trengs bare for lag 3. Uten
 * den hoppes laget over — da er `valider` den samme funksjonen som før, og
 * kallsteder som ikke har hele skjemaet for hånden virker uendret.
 */
export function valider(felt, svar, ctx) {
    // Låst og satt av serveren: innsenderen kan ikke rette et tomt felt, så
    // det kan heller ikke stoppe innsendingen.
    if (felt?.Type === 'Innsenderdata') return { ok: true };
    // Obligatorisk-sjekk
    const erTom = !svar || svar.length === 0 || (svar.length === 1 && (svar[0] === '' || svar[0] == null));
    if (felt.Obligatorisk && erTom) {
        return { ok: false, feilmelding: 'Dette feltet er obligatorisk' };
    }
    // Et delskjema med «minst N linjer» er ikke fornøyd med ingen.
    if (erTom && felt.Type === 'Delskjema' && delskjema.grenser(felt).min > 0) {
        return { ok: false, feilmelding: `Legg til minst ${delskjema.grenser(felt).min}` };
    }
    if (erTom) return { ok: true }; // Ikke-obligatorisk + tomt = greit

    const førsteVerdi = svar[0];
    switch (felt.Type) {
        case 'Delskjema': {
            const feil = _validerDelskjema(felt, svar);
            if (feil) return { ok: false, feilmelding: feil };
            break;
        }
        case 'E-post':
            if (!_erGyldigEpost(førsteVerdi)) return { ok: false, feilmelding: 'Ugyldig e-postadresse' };
            break;
        case 'Fodselsnummer':
            if (!_erGyldigFodselsnummer(førsteVerdi)) return { ok: false, feilmelding: 'Ugyldig fødselsnummer (feil kontrollsiffer)' };
            break;
        case 'Kontonummer':
            if (!_erGyldigKontonummer(førsteVerdi)) return { ok: false, feilmelding: 'Ugyldig kontonummer (feil kontrollsiffer)' };
            break;
        case 'Postnummer':
            if (!/^\d{4}$/.test(String(førsteVerdi))) return { ok: false, feilmelding: 'Velg et postnummer fra forslagslisten' };
            break;
        case 'Sted':
            // Koordinatene er valgfrie, men står de der, skal de være gyldige.
            if (svar[1] && !/^-?\d+(\.\d+)?$/.test(String(svar[1]))) {
                return { ok: false, feilmelding: 'Ugyldige koordinater — skriv breddegrad og lengdegrad, f.eks. 59.91273, 10.74609' };
            }
            if (felt.Obligatorisk && !svar[0] && !svar[1]) return { ok: false, feilmelding: 'Dette feltet er obligatorisk' };
            break;
        case 'Tall':
        case 'Valuta': {
            const n = Number(førsteVerdi);
            if (isNaN(n)) return { ok: false, feilmelding: 'Må være et tall' };
            if (felt.Min_verdi != null && n < felt.Min_verdi) return { ok: false, feilmelding: `Må være minst ${felt.Min_verdi}` };
            if (felt.Max_verdi != null && n > felt.Max_verdi) return { ok: false, feilmelding: `Må være maks ${felt.Max_verdi}` };
            break;
        }
    }

    // Lag 3: vilkår som kan vise til andre felter. Hopper over seg selv
    // uten ctx, og hver enkelt regel hopper over seg selv til feltene den
    // viser til er utfylt — se `forsteBrudd` i vilkar.js.
    if (ctx && Array.isArray(felt.Validering) && felt.Validering.length) {
        const brudd = forsteBrudd(felt.Validering, ctx.seksjoner, ctx.behandling, ctx);
        if (brudd) return { ok: false, feilmelding: brudd.Melding || 'Ugyldig verdi' };
    }

    return { ok: true };
}

/**
 * Antall linjer og hver linje mot sine felt. Feilen sier hvilken linje og
 * hvilket felt, så den kan rettes uten å lete. Null når alt er i orden.
 */
function _validerDelskjema(felt, svar) {
    const { min, maks } = delskjema.grenser(felt);
    if (svar.length < min) return `Legg til minst ${min} (${svar.length} nå)`;
    if (svar.length > maks) return `Høyst ${maks} linjer (${svar.length} nå)`;
    const felter = delskjema.svarfelter(felt);
    for (let i = 0; i < svar.length; i++) {
        const linje = delskjema.svarTilLinje(svar[i]);
        if (linje._rå !== undefined) continue; // kryptert eller eldre tekst: kan ikke kontrolleres
        for (const f of felter) {
            const r = valider(f, linje[f.Nokkel] || []);
            if (!r.ok) return `Linje ${i + 1}, ${f.Tekst?.Verdi || f.Nokkel}: ${r.feilmelding}`;
        }
    }
    return null;
}

function _erGyldigEpost(s) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s).trim());
}

/**
 * Mod-11-sjekk for fødselsnummer (11 siffer).
 * Kilder: standard norsk mod-11 med vektene 3,7,6,1,8,9,4,5,2 og 5,4,3,2,7,6,5,4,3,2.
 */
function _erGyldigFodselsnummer(s) {
    const n = String(s).replace(/\D/g, '');
    if (n.length !== 11) return false;
    const v1 = [3, 7, 6, 1, 8, 9, 4, 5, 2];
    const v2 = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum1 = 0;
    for (let i = 0; i < 9; i++) sum1 += parseInt(n[i], 10) * v1[i];
    let k1 = 11 - (sum1 % 11);
    if (k1 === 11) k1 = 0;
    if (k1 === 10) return false;
    if (k1 !== parseInt(n[9], 10)) return false;
    let sum2 = 0;
    for (let i = 0; i < 10; i++) sum2 += parseInt(n[i], 10) * v2[i];
    let k2 = 11 - (sum2 % 11);
    if (k2 === 11) k2 = 0;
    if (k2 === 10) return false;
    return k2 === parseInt(n[10], 10);
}

/**
 * Mod-11-sjekk for kontonummer (11 siffer).
 */
function _erGyldigKontonummer(s) {
    const n = String(s).replace(/\D/g, '');
    if (n.length !== 11) return false;
    const v = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += parseInt(n[i], 10) * v[i];
    let k = 11 - (sum % 11);
    if (k === 11) k = 0;
    if (k === 10) return false;
    return k === parseInt(n[10], 10);
}

// ==================== SVAR-OPPSLAG ====================

/**
 * Nøkkel for å koble et lagret svar til feltet i definisjonen: «seksjon-felt».
 *
 * Seksjonsnummeret heter to ting. Skjemaer lagret av denne appen har begge —
 * `samleSeksjonerFraDom` nedenfor skriver `Seksjon_nummer` og `Nummer` med
 * samme verdi. Skjemadefinisjoner og skjemaer fra den opprinnelige Function
 * App-versjonen har bare `Seksjon_nummer`.
 *
 * Leser man bare `Nummer`, blir nøkkelen «undefined-01» for de sistnevnte.
 * Da bommer hvert eneste oppslag, og skjemaet viser «(ikke besvart)» på alle
 * felt selv om svarene ligger urørt i rada. Det er ikke en delvis feil som
 * lar seg oppdage på ett felt — det ser ut som tapte data.
 *
 * Feltnummeret paddes alltid, slik at «1» og «01» er samme nøkkel uansett
 * hvilken side den kommer fra.
 *
 * Tar både objekter og rene numre, siden kallerne har det ene eller det andre.
 */
export function svarNokkel(seksjon, felt) {
    const sek = (seksjon && typeof seksjon === 'object')
        ? (seksjon.Nummer ?? seksjon.Seksjon_nummer)
        : seksjon;
    const nr = (felt && typeof felt === 'object') ? felt.Nummer : felt;
    return `${sek}-${String(nr).padStart(2, '0')}`;
}

/**
 * Oppslag fra et lagret skjema til feltene i definisjonen.
 *
 * Slår opp på feltets `Id` først, og faller tilbake til posisjon. Rekkefølgen
 * er poenget: `Nummer` tildeles etter posisjon, så det forskyves når et felt
 * slettes eller flyttes i editoren. Et gammelt svar havner da under
 * nabospørsmålet — og det er verre enn et tomt felt, for det ser riktig ut.
 * `Id` står stille.
 *
 * Skjemaer lagret før Id-en fulgte med har bare posisjonsveien, derfor
 * beholdes den.
 */
export function byggSvarOppslag(seksjoner, definisjonSeksjoner) {
    // Hvilke felt-id-er kjenner definisjonen fortsatt? Et lagret svar som hører
    // til en av dem skal BARE nås via Id. Uten dette ville feltet som nå står
    // på svarets gamle posisjon fått det i tillegg, og samme svar dukket opp
    // to steder — det ene riktig, det andre ikke.
    const idIDefinisjonen = new Set();
    for (const seksjon of (definisjonSeksjoner || [])) {
        for (const felt of (seksjon.Felter || [])) {
            if (felt.Id) idIDefinisjonen.add(felt.Id);
        }
    }

    const svarPåId = new Map(), svarPåPos = new Map();
    const tekstPåId = new Map(), tekstPåPos = new Map();

    for (const seksjon of (seksjoner || [])) {
        for (const felt of (seksjon.Felter || [])) {
            const pos = svarNokkel(seksjon, felt);
            // Posisjonsveien er for svar definisjonen ikke kan finne på Id:
            // eldre skjemaer uten felt-id, og felt som har mistet sin.
            if (!(felt.Id && idIDefinisjonen.has(felt.Id))) {
                svarPåPos.set(pos, felt.Svar || []);
                if (Array.isArray(felt.SvarTekst)) tekstPåPos.set(pos, felt.SvarTekst);
            }
            if (felt.Id) {
                svarPåId.set(felt.Id, felt.Svar || []);
                if (Array.isArray(felt.SvarTekst)) tekstPåId.set(felt.Id, felt.SvarTekst);
            }
        }
    }

    return {
        svar(seksjon, felt) {
            if (felt?.Id && svarPåId.has(felt.Id)) return svarPåId.get(felt.Id);
            return svarPåPos.get(svarNokkel(seksjon, felt)) || [];
        },
        tekst(seksjon, felt) {
            if (felt?.Id && tekstPåId.has(felt.Id)) return tekstPåId.get(felt.Id);
            return tekstPåPos.get(svarNokkel(seksjon, felt)) || null;
        }
    };
}

// ==================== SEKSJONER FRA DOM ====================

/**
 * Bygger en normalisert seksjoner-struktur fra det som er utfylt i DOM.
 * Formatet matcher hva vilkar.evaluerVilkar forventer: hver felt har
 * { Id, Nummer, Type, Svar }. Brukes til dynamisk Vises-evaluering.
 *
 * @param {object[]} seksjoner  — fra skjemadefinisjonen
 * @returns {object[]}
 */
export function samleSeksjonerFraDom(seksjoner) {
    return (seksjoner || []).map(sek => ({
        Seksjon_nummer: sek.Seksjon_nummer,
        Nummer: sek.Seksjon_nummer,
        Felter: (sek.Felter || []).map(felt => {
            const feltId = `felt-${sek.Seksjon_nummer}-${felt.Nummer}`;
            const svar = felt.Type === 'Informasjon' ? [] : hentSvarFraDom(feltId, felt.Type);
            return { Id: felt.Id, Nummer: felt.Nummer, Type: felt.Type, Svar: svar };
        })
    }));
}

// ==================== MARKDOWN ====================

/**
 * Enkel Markdown-parser for skjemaforklaring. Støtter:
 *   **bold**  *italic*  [tekst](url)  `kode`
 *   Overskrifter (# ## ###)
 *   Punktlister (- item)
 *   Nummererte lister (1. item)
 *   Linjeskift → <br>, avsnittsskift → <p>
 *
 * Escape HTML før prosessering for sikkerhet. Ingen ekstern parser trengs.
 */
export function parseMarkdown(tekst) {
    if (!tekst) return '';
    let s = escapeHtml(tekst);

    // Overskrifter (må komme før andre transformasjoner)
    s = s.replace(/^### (.+)$/gm, '<h3>$1</h3>');
    s = s.replace(/^## (.+)$/gm, '<h2>$1</h2>');
    s = s.replace(/^# (.+)$/gm, '<h1>$1</h1>');

    // Lister — samle sammenhengende linjer.
    // Blokken avsluttes med «\n\n» fordi mønsteret spiser linjeskiftet etter
    // siste punkt. Uten det havner neste avsnitt i samme blokk som listen, og
    // siden blokken da starter med <ul>, slipper den gjennom
    // avsnittsinnpakningen nedenfor — teksten ble stående uten <p>.
    s = s.replace(/(^|\n)((?:- .+(?:\n|$))+)/g, (_m, pre, blokk) => {
        const items = blokk.trim().split(/\n/).map(l => '<li>' + l.replace(/^- /, '') + '</li>').join('');
        return pre + '<ul>' + items + '</ul>\n\n';
    });
    s = s.replace(/(^|\n)((?:\d+\. .+(?:\n|$))+)/g, (_m, pre, blokk) => {
        const items = blokk.trim().split(/\n/).map(l => '<li>' + l.replace(/^\d+\. /, '') + '</li>').join('');
        return pre + '<ol>' + items + '</ol>\n\n';
    });

    // Inline: bold, italic, kode, lenke
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // Bilder: ![alt](url) — MÅ komme før lenkeregelen. Ellers treffer den
    // `[alt](url)` inne i bildet og lar utropstegnet stå igjen alene.
    //
    // Samme skjema-godkjenning som lenker: http(s), relativ (/) eller
    // fragment. `javascript:` og `data:` slipper ikke gjennom. Teksten er alt
    // escapet øverst, så alt-teksten kan ikke bære markup.
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+|\/[^)]*)\)/g,
        '<img class="md-bilde" src="$2" alt="$1" loading="lazy">');

    // Lenker: [tekst](url) — aksepterer http(s), relative (/), og fragmenter (#).
    // Blokkerer javascript:/data: for XSS. Egen class md-lenke for lenkestil.
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+|\/[^)]*|#[^)]*)\)/g,
        '<a class="md-lenke" href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    // Avsnitt/linjeskift — dobbel newline til </p><p>, enkel til <br>
    // Men ikke inne i eksisterende blokk-tags (h1-h3, ul, ol, li)
    s = s.split(/\n\n+/).map(par => {
        const trimmed = par.trim();
        if (!trimmed) return '';
        // Hopp innpakking hvis allerede blokk-nivå
        if (/^<(h[1-6]|ul|ol|li|p|blockquote)/i.test(trimmed)) return trimmed;
        return '<p>' + trimmed.replace(/\n/g, '<br>') + '</p>';
    }).join('');
    return s;
}

/**
 * Render Skjemaforklaring/felt-tekst basert på Format-flagget.
 * Returnerer HTML-string (allerede escape'd der det passer).
 */
export function renderTekst(tekstObj) {
    if (!tekstObj) return '';
    // Skjemaforklaring bruker .Innhold, felt-Tekst/Undertittel bruker .Verdi.
    // Migrerte skjematyper fra legacy kan ha begge — prioriter Verdi, fall tilbake til Innhold.
    const verdi = tekstObj.Verdi ?? tekstObj.Innhold ?? '';
    if (!verdi) return '';
    if (tekstObj.Format === 'Markdown') return parseMarkdown(verdi);
    return escapeHtml(verdi);
}

/**
 * Inline-variant av renderTekst — for label/tittel-kontekster hvor blokk-
 * elementer (<p>, <ul>, <h1-3>) ville ødelagt layout. Støtter bold, italic,
 * code, lenker. Ingen paragraph-wrapping.
 */
export function renderTekstInline(tekstObj) {
    if (!tekstObj) return '';
    const verdi = tekstObj.Verdi ?? tekstObj.Innhold ?? '';
    if (!verdi) return '';
    if (tekstObj.Format !== 'Markdown') return escapeHtml(verdi);
    let s = escapeHtml(verdi);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+|\/[^)]*|#[^)]*)\)/g,
        '<a class="md-lenke" href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
}

// ==================== UTILITY ====================

// escapeHtml bodde her, og var én av fem kopier med tre ulike navn. Den
// re-eksporteres fordi ti filer importerer den herfra — men selve regelen
// bor nå ett sted, i escape.js.
export { escapeHtml, escapeJsIAttributt };
