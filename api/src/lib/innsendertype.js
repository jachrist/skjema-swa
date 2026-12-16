/**
 * Sendte en ekstern denne saken — altså noen som ikke er logget inn?
 *
 * Merkene settes av lagreSkjema (functions/skjemaer.js):
 *
 *   EksternInnsender      OTP (engangskode)
 *   Utsending_BatchId     svar på en utsendingslenke
 *   Utsending_Innlogget   … og mottakeren var en ansatt som logget inn
 *                         (16.12.2026, se lib/utsending-mottakertype.js)
 *
 * Et svar på en utsendingslenke var alltid eksternt til 16.12.2026. Nå kan
 * en utsending gå til innloggede og eksterne i samme batch, og den innloggede
 * er en vanlig innsender: navnet slås opp, Innsenderdata fylles, lederen
 * finnes i HR, og lenker om saken trenger ikke sak-token.
 *
 * Regelen sto i fire eksemplarer (ekstern-auth, innsenderdata-kallet i
 * skjemaer.js, innsenders-leder og feltperson) før den samlet seg her.
 * Ingen avhengigheter, så alle kan lese den.
 */
function erEksternInnsender(skjema) {
    if (skjema?.EksternInnsender === true) return true;
    return !!skjema?.Utsending_BatchId && skjema?.Utsending_Innlogget !== true;
}

module.exports = { erEksternInnsender };
