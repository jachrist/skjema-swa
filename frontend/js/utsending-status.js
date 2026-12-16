/**
 * utsending-status.js — status for én utsending, for admin og for bestilleren.
 *
 * To sider viser den samme batchen: Administrasjon → Utsendinger (admin.html)
 * og «Min utsending» (utsending.html), som bestilleren av en masseutsending
 * når fra saken sin (16.12.2026). Tabellen og knappenes regler står her, så
 * de to ikke svarer ulikt om den samme utsendingen.
 *
 * Svaret fra `GET /api/utsending/batch/{id}` har to former for radene:
 * admin får `SvarSkjemaId`, bestilleren bare `Besvart` (lib/utsending-bestiller.js).
 * `besvart()` leser begge.
 *
 * Alt fra serveren går gjennom escapeHtml. Tallene er tall fra
 * `oppsummer()` i backend.
 */
import { escapeHtml } from './escape.js';

export const besvart = (r) => r?.Besvart === true || !!r?.SvarSkjemaId;

/** Er lenka gått ut? Samme regel som `erSendt` i api/src/lib/utsending-storage.js. */
export const erSendt = (r) => !!r?.Sendt || !r?.Utsendingsdato;

export function formatDato(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Hva knappene kan gjøre nå. `send`: noen venter på en senere dato eller på
 * jobben. `purr`: noen har fått lenka og ikke svart. Serveren sjekker det
 * samme på nytt; dette er bare for å ikke tilby en knapp som ikke gjør noe.
 */
export function handlinger(data, nå = new Date().toISOString()) {
    const rader = Array.isArray(data?.rader) ? data.rader : [];
    const aapen = (r) => !besvart(r) && !(r.Avslutningsdato && r.Avslutningsdato < nå);
    return {
        send: rader.some(r => aapen(r) && !erSendt(r)),
        purr: rader.some(r => aapen(r) && erSendt(r))
    };
}

const GRID = 'grid-template-columns: minmax(160px, 1.6fr) 90px 140px 140px 140px; gap: 12px;';

/** Tallene og tabellen. Tom streng-kolonner vises som «—». */
export function statusHtml(data) {
    const rader = Array.isArray(data?.rader) ? data.rader : [];
    const strek = '<span style="color: var(--text-secondary);">—</span>';
    const tall = [
        [data.antall, 'mottakere', ''],
        [data.sendt, 'sendt', ''],
        [data.besvart, 'besvart', 'color: var(--success);'],
        [data.ubesvart, 'ubesvart', 'color: var(--warning);']
    ].map(([n, t, stil]) => `<div style="${stil}"><strong>${Number(n) || 0}</strong> ${t}</div>`).join('');
    const typer = Number(data.innlogget) > 0
        ? `<div class="meta" style="margin-bottom: 8px;">${Number(data.innlogget) || 0} logger inn, ${Number(data.ekstern) || 0} svarer uten innlogging</div>`
        : '';
    return `
        <div style="display: flex; gap: 20px; flex-wrap: wrap; margin-bottom: 8px; font-size: 14px;">${tall}</div>
        ${typer}
        <div style="overflow-x: auto;">
        <div class="utsending-hode" style="display: grid; ${GRID} font-size: 11.5px; font-weight: 600; color: var(--text-secondary); padding: 6px 0; border-bottom: 1px solid var(--border-color); min-width: 640px;">
            <div>Mottaker</div><div>Svarer</div><div>Sendt</div><div>Besvart</div><div>Sist purret</div>
        </div>
        ${rader.map(r => `
            <div class="utsending-rad" style="display: grid; ${GRID} font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--border-color); min-width: 640px;">
                <div style="overflow-wrap: anywhere;">${escapeHtml(r.Mottaker)}</div>
                <div>${r.Innlogging === true ? 'innlogget' : 'via lenke'}</div>
                <div>${erSendt(r)
                    ? escapeHtml(formatDato(r.Sendt || r.Opprettet))
                    : `<span style="color: var(--text-secondary);">planlagt ${escapeHtml(formatDato(r.Utsendingsdato))}</span>`}</div>
                <div>${besvart(r)
                    ? `<span style="color: var(--success);">✓</span> ${escapeHtml(formatDato(r.SvarTid))}`
                        + (r.SvarSkjemaId ? ` <small>${escapeHtml(r.SvarSkjemaId)}</small>` : '')
                    : strek}</div>
                <div>${r.SistPurret ? escapeHtml(formatDato(r.SistPurret)) : '<span style="color: var(--text-secondary);">aldri</span>'}</div>
            </div>`).join('')}
        </div>`;
}
