/**
 * Arbeidsdager: mandag–fredag, utenom norske helligdager.
 *
 * Brukes av «Nylig lukket» i oppgavelista (admin.html): punkter som er lukket
 * i løpet av de to siste arbeidsdagene.
 *
 * Helligdagene er de lovfestede: nyttårsdag, skjærtorsdag, langfredag, 1. og
 * 2. påskedag, 1. mai, 17. mai, Kristi himmelfartsdag, 1. og 2. pinsedag,
 * 1. og 2. juledag. Påsken regnes ut (den gregorianske algoritmen), de andre
 * bevegelige dagene følger av den. 1. påskedag og 1. pinsedag står ikke i
 * lista: de er alltid søndager, og søndag er fri uansett. Uten helligdagene ville «de to siste
 * arbeidsdagene» etter jul vært 25. og 26. desember.
 *
 * Alt regnes i nettleserens lokale tid: en dag er det brukeren kaller en dag.
 */

/** Første påskedag for et år, som [måned (0–11), dag]. */
export function paaskedag(aar) {
    const a = aar % 19, b = Math.floor(aar / 100), c = aar % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const maaned = Math.floor((h + l - 7 * m + 114) / 31);
    const dag = ((h + l - 7 * m + 114) % 31) + 1;
    return [maaned - 1, dag];
}

const nokkel = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Helligdagene for et år, som nøkler `år-måned-dag` (måned 0–11). */
function helligdager(aar) {
    const [pm, pd] = paaskedag(aar);
    const fraPaaske = (n) => nokkel(new Date(aar, pm, pd + n));
    return new Set([
        nokkel(new Date(aar, 0, 1)),
        fraPaaske(-3), fraPaaske(-2), fraPaaske(1),
        nokkel(new Date(aar, 4, 1)), nokkel(new Date(aar, 4, 17)),
        fraPaaske(39), fraPaaske(50),
        nokkel(new Date(aar, 11, 25)), nokkel(new Date(aar, 11, 26))
    ]);
}

export function erArbeidsdag(d) {
    const ukedag = d.getDay();
    if (ukedag === 0 || ukedag === 6) return false;
    return !helligdager(d.getFullYear()).has(nokkel(d));
}

/**
 * Starten (kl. 00 lokal tid) på den eldste av de `antall` siste arbeidsdagene.
 * I dag teller med når i dag er en arbeidsdag.
 *
 * Mandag gir fredag kl. 00 (fredag og mandag). Lørdag gir torsdag kl. 00
 * (torsdag og fredag), og det som ble lukket i helgen, er også med.
 */
export function nyligFra(naa = new Date(), antall = 2) {
    const d = new Date(naa.getFullYear(), naa.getMonth(), naa.getDate());
    let funnet = 0;
    for (let i = 0; i < 60; i++) {
        if (erArbeidsdag(d)) {
            funnet++;
            if (funnet === antall) return d;
        }
        d.setDate(d.getDate() - 1);
    }
    return d;
}
