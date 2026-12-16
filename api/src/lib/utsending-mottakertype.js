/**
 * Logger mottakeren inn, eller svarer hen via lenka alene?
 *
 * Ønsket 16.12.2026: en masseutsending skal kunne gå til ansatte og
 * studenter (som logger inn) og til eksterne (som ikke kan) i SAMME batch.
 * Til da var hver mottaker ekstern: lenka ga tilgang uten innlogging, og
 * svaret ble lagret uten navn, uten Innsenderdata og uten leder.
 *
 * En mottaker er **innlogget** når adressen finnes i
 *
 *   HrAnsatte       (ansatte, fra FHSMasterdata — lib/hr-storage.js)
 *   EmneStudenter   (studenter, fra FS — lib/emner-storage.js)
 *
 * Begge er nøklet på adressen i små bokstaver, og det er den samme adressen
 * innloggingen gir (UPN-en) — Innsenderdata slår opp på samme måte. Alle
 * andre er eksterne.
 *
 * Kommentaren i utsending-storage.js sa at denne klassifiseringen var «en
 * oppgave uten et ærlig svar» — domenet varierer mellom miljøene, og
 * teamcachen er en cache. Det var riktig da. HR- og FS-kopiene er registre,
 * og de er de samme som resten av løsningen stoler på om hvem en innlogget
 * person er.
 *
 * Feiler et av oppslagene, kastes feilen. Å gjøre alle til eksterne i
 * stillhet ville gitt ansatte en lenke uten innlogging, og et skjema uten
 * ekstern tilgang ville avvist hele utsendingen med en melding som peker
 * feil vei.
 *
 * Er HR eller FS ikke satt opp i miljøet, er tabellene tomme, og alle blir
 * eksterne — som før 16.12.2026.
 */
const KILDER = {
    ansatte: async () => new Set((await require('./hr-storage').hentAnsatte())
        .map(a => String(a?.Epost || '').trim().toLowerCase()).filter(Boolean)),
    studenter: () => require('./emner-storage').hentStudentUpner()
};

const normaliser = (a) => String(a || '').trim().toLowerCase();

/**
 * @param {string[]} adresser
 * @param {{ ansatte: () => Promise<Set<string>>, studenter: () => Promise<Set<string>> }} [kilder]
 * @returns {Promise<Map<string, boolean>>} adresse i små bokstaver → logger inn
 */
async function klassifiser(adresser, kilder = KILDER) {
    const ut = new Map();
    const unike = [...new Set((adresser || []).map(normaliser).filter(Boolean))];
    if (unike.length === 0) return ut;
    // Lastes bare når det finnes en adresse med @: et mobilnummer logger aldri inn.
    const medAt = unike.filter(a => a.includes('@'));
    const [ansatte, studenter] = medAt.length
        ? await Promise.all([kilder.ansatte(), kilder.studenter()])
        : [new Set(), new Set()];
    for (const a of unike) ut.set(a, ansatte.has(a) || studenter.has(a));
    return ut;
}

module.exports = { klassifiser, KILDER };
