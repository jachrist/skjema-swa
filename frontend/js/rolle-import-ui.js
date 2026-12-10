/**
 * Rolleimport fra Excel/CSV i nettleseren: sending og visning av planen.
 *
 * Brukt av adminportalen (admin.html) og siden for rolleeiere
 * (rolleforvaltning.html). Fram til 10.12.2026 sto dette inline i admin.html;
 * med to sider ville en kopi gitt to forhåndsvisninger som kunne svare ulikt.
 *
 * Fila sendes to ganger: først som tørrkjøring for å vise planen, så med
 * `bekreft=true` for å utføre den. Serveren kjører samme kode begge ganger, så
 * det som vises er det som skjer. Hvem som får importere hva, avgjør serveren
 * (`POST /api/roller/import`): en rolleeier bare egne roller.
 */
import { escapeHtml } from './escape.js';

/** Send fila. `null` uten fil. Kaster med `e.data` fra serveren ved feil. */
export async function sendRolleImport(fil, bekreft) {
    if (!fil) return null;
    const fd = new FormData();
    fd.append('fil', fil);
    if (bekreft) fd.append('bekreft', 'true');
    const res = await fetch('/api/roller/import', { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({ melding: `${res.status} ${res.statusText}` }));
    if (!res.ok) { const e = new Error(data.melding || 'Import feilet'); e.data = data; throw e; }
    return data;
}

export function importListeHtml(tittel, rader, antall) {
    if (!antall) return '';
    const vist = (rader || []).map(r =>
        `${escapeHtml(r.Rolle)}${r.Omfang ? '(' + escapeHtml(r.Omfang) + ')' : ''} — ${escapeHtml(r.UPN)}`
    ).join('<br>');
    const mer = antall > (rader || []).length ? `<br><em>…og ${antall - rader.length} til</em>` : '';
    return `<div style="margin-top: 8px;">
        <div style="font-weight: 600; font-size: 12px;">${escapeHtml(tittel)} (${antall})</div>
        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">${vist}${mer}</div>
    </div>`;
}

/**
 * Hva importen i det hele tatt kan røre.
 *
 * «Fjerner 22» er umulig å vurdere uten dette: tallet sier hva som skjer, men
 * ikke hva fila har lov til å røre. Fram til 05.10.2026 hadde den lov til å
 * røre alt, og en fil med fire rader foreslo å slette 22 fra en helt annen
 * rolle.
 */
export function importOmradeHtml(grupper) {
    if (!grupper || grupper.length === 0) return '';
    const vist = grupper.map(g =>
        `${escapeHtml(g.Rolle)}${g.Omfang ? ' (' + escapeHtml(g.Omfang) + ')' : ''}`
    ).join(', ');
    return `<div style="margin-top: 8px; font-size: 12px; color: var(--text-secondary);">
        <strong>Importen gjelder ${grupper.length} rolle${grupper.length === 1 ? '' : 'r'}:</strong>
        ${vist}.<br>Roller som ikke står her, røres ikke.
    </div>`;
}

export function importFeillisteHtml(feil) {
    if (!feil || feil.length === 0) return '';
    const vist = feil.slice(0, 20).map(f =>
        `Linje ${escapeHtml(String(f.linje))}: ${escapeHtml(f.melding)}`
    ).join('<br>');
    const mer = feil.length > 20 ? `<br><em>…og ${feil.length - 20} til</em>` : '';
    return `<div class="banner advarsel" style="margin-top: 10px;">
        <strong>${feil.length} rad${feil.length === 1 ? '' : 'er'} ble hoppet over:</strong><br>${vist}${mer}
    </div>`;
}

/**
 * Forhåndsvisningen av planen. `utforKnapp` er HTML-en til knappen som utfører
 * importen; den vises bare når det er noe å endre.
 */
export function importForhandsvisningHtml(r, utforKnapp) {
    const s = r.sammendrag;
    const endringer = s.leggTil + s.oppdater + s.fjern;
    return `
        <div class="banner ${endringer ? 'info' : 'suksess'}">
            Leste <strong>${s.lest}</strong> rad${s.lest === 1 ? '' : 'er'} fra ${escapeHtml(r.filnavn)}.
            ${endringer
                ? `Importen vil legge til <strong>${s.leggTil}</strong>, oppdatere <strong>${s.oppdater}</strong>
                   og fjerne <strong>${s.fjern}</strong>.`
                : 'Ingenting å endre — lista er allerede i takt med fila.'}
            ${s.uendret ? `<br><small>${s.uendret} rad${s.uendret === 1 ? '' : 'er'} er uendret.</small>` : ''}
            ${s.manuelle ? `<br><small>${s.manuelle} rad${s.manuelle === 1 ? '' : 'er'} finnes fra før som manuelt innlagt og røres ikke.</small>` : ''}
        </div>
        ${importOmradeHtml(r.grupper)}
        ${importFeillisteHtml(r.feil)}
        ${importListeHtml('Legges til', r.eksempler.leggTil, s.leggTil)}
        ${importListeHtml('Oppdateres', r.eksempler.oppdater, s.oppdater)}
        ${importListeHtml('Fjernes', r.eksempler.fjern, s.fjern)}
        ${importListeHtml('Står urørt (manuelt innlagt)', r.eksempler.manuelle, s.manuelle)}
        ${endringer ? `<div class="knapp-rad" style="margin-top: 12px;">${utforKnapp}</div>` : ''}
    `;
}

/** Resultatet etter en utført import. */
export function importResultatHtml(r) {
    const s = r.sammendrag;
    return `
        <div class="banner suksess">
            ✓ Importert fra ${escapeHtml(r.filnavn)}: ${s.leggTil} lagt til, ${s.oppdater} oppdatert,
            ${s.fjern} fjernet.
        </div>
        ${importFeillisteHtml(r.feil)}
    `;
}

/** En feil fra serveren, med radene den hoppet over. */
export function importFeilHtml(e) {
    return `<div class="banner feil">${escapeHtml(e.message)}</div>${importFeillisteHtml(e.data?.feil)}`;
}
