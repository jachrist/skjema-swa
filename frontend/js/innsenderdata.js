/**
 * Opplysningene felttypen Innsenderdata kan vise (07.12.2026).
 *
 * TVILLING av `OPPLYSNINGER` i api/src/lib/innsenderdata.js, som slår dem
 * opp. Editoren kan ikke `require` backend, så lista står to steder, og
 * api/test/innsenderdata.test.js krever at id, navn og kilde er like.
 */
export const OPPLYSNINGER = [
    { id: 'Avdeling', navn: 'Avdeling', kilde: 'HR' },
    { id: 'Enhet', navn: 'Enhet', kilde: 'HR' },
    { id: 'Tjenestested', navn: 'Tjenestested', kilde: 'HR' },
    { id: 'LinjeLeder', navn: 'Nærmeste leder (linjeleder)', kilde: 'HR' },
    { id: 'AutoriserendeLeder', navn: 'Autoriserende leder', kilde: 'HR' },
    { id: 'AvdSeksjonsLeder', navn: 'Avdelings- eller seksjonsleder', kilde: 'HR' },
    { id: 'SikkerhetsLeder', navn: 'Sikkerhetsleder', kilde: 'HR' },
    { id: 'Emner', navn: 'Emnene studenten tar', kilde: 'FS' }
];
