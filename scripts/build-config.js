/**
 * Genererer frontend/js/config.js fra config/env.<miljø>.json.
 * Bare oppføringer merket med "public": true tas med — resten er
 * server-side og eksponeres aldri til nettleseren.
 *
 * Bruk:  node scripts/build-config.js dev
 *        node scripts/build-config.js prod
 *        node scripts/build-config.js preview
 *        node scripts/build-config.js lokal
 */
const fs = require('fs');
const path = require('path');

const miljo = process.argv[2];
if (!['dev', 'prod', 'preview', 'lokal'].includes(miljo)) {
    console.error('Bruk: node scripts/build-config.js <dev|prod|preview|lokal>');
    process.exit(1);
}

// `development`-ALIASET ER FJERNET (15.10.2026), og det er med vilje.
//
// Det rutet `development` til pilot som bakoverkompatibilitet. Da `dev` ble
// et ekte miljø, ble aliaset aktivt villedende: to navn som ligner og peker
// på hver sin ting. `node scripts/build-config.js development` ville bygget
// PILOT mens den som skrev det mente dev. Navnet avvises nå i stedet, og
// feilmeldingen viser de gyldige.
//
// `PRODUCTION`-ALIASET ER FJERNET (27.10.2026), av samme grunn.
//
// Det sto igjen fordi `config/env.pilot.json` skulle sette
// `MILJO=production`. Det var feil: pinget 27.10.2026 svarer v2-dev (pilot)
// `pilot`, og den som har `Production` er v2-PROD. Et byggnavn som heter
// production og bygger pilot, er nøyaktig fellen over — med prod i stedet
// for dev. Ingen workflow sendte det.
//
// `pilot` ER FJERNET (30.11.2026): v2-dev er ute av drift, og med den
// config/env.pilot.json og staticwebapp.config.pilot.json.
const envFil = path.join(__dirname, '..', 'config', `env.${miljo}.json`);
if (!fs.existsSync(envFil)) {
    console.error(`Fant ikke ${envFil}`);
    process.exit(1);
}
const konfig = JSON.parse(fs.readFileSync(envFil, 'utf8'));

const publicVerdier = {};
for (const [nokkel, verdi] of Object.entries(konfig)) {
    if (verdi && typeof verdi === 'object' && verdi.public === true) {
        publicVerdier[nokkel] = verdi.value;
    }
}

/**
 * Byggstempelet — hvilken commit som faktisk kjører.
 *
 * Lagt til 23.09.2026, etter en time brukt på å finne ut om en rettelse var
 * ute i miljøet eller ikke. Det spørsmålet lot seg ikke besvare: API-svaret
 * så feil ut, koden så riktig ut, og deploy-jobben var grønn. Uten et stempel
 * er «er dette deployet?» et gjettespørsmål — og et dyrt et.
 *
 * GITHUB_SHA settes av Actions. Lokalt blir det 'lokal', som er det ærlige
 * svaret: da er det arbeidstreet ditt som kjører, ikke en commit.
 */
const bygg = {
    commit: (process.env.GITHUB_SHA || '').slice(0, 7) || 'lokal',
    kjoring: process.env.GITHUB_RUN_NUMBER || '',
    tid: new Date().toISOString(),
    miljø: miljo
};

const ut = `// GENERERT av scripts/build-config.js — ikke rediger manuelt.\n`
    + `export const CONFIG = ${JSON.stringify(publicVerdier, null, 4)};\n`
    + `export const BUILD = ${JSON.stringify(bygg, null, 4)};\n`;

// Samme stempel til API-et. Det er to separate spørsmål — frontend og API
// deployes sammen, men en av dem kan bli hengende, og da vil man vite hvilken.
const versjonFil = path.join(__dirname, '..', 'api', 'src', 'versjon.json');
fs.writeFileSync(versjonFil, JSON.stringify(bygg, null, 4) + '\n');
console.log(`Skrev ${versjonFil} (commit=${bygg.commit})`);

const utFil = path.join(__dirname, '..', 'frontend', 'js', 'config.js');
fs.writeFileSync(utFil, ut);
console.log(`Skrev ${utFil} for miljø=${miljo}`);
console.log(`Publiserte ${Object.keys(publicVerdier).length} public-verdier: ${Object.keys(publicVerdier).join(', ')}`);

// Kopier riktig staticwebapp.config.<miljø>.json → staticwebapp.config.json
// Dev og prod har ulik auth-konfig (klienthemmelighet mot sertifikat via KV).
//
// PREVIEW HAR INGEN EGEN FIL. Den avledes av prod sin, med bare admin
// slippet inn — se scripts/preview-swa-config.js.
const swaMal = [
    path.join(__dirname, '..', 'staticwebapp.config.json'),
    path.join(__dirname, '..', 'frontend', 'staticwebapp.config.json')
];
const swaConfigKilde = path.join(__dirname, '..', `staticwebapp.config.${miljo}.json`);
if (miljo === 'preview') {
    const { previewKonfig } = require('./preview-swa-config');
    const prodFil = path.join(__dirname, '..', 'staticwebapp.config.prod.json');
    const tekst = JSON.stringify(previewKonfig(JSON.parse(fs.readFileSync(prodFil, 'utf8'))), null, 4) + '\n';
    for (const m of swaMal) fs.writeFileSync(m, tekst);
    console.log(`Avledet preview-konfigurasjonen fra staticwebapp.config.prod.json → ${swaMal.map(m => path.relative(path.join(__dirname, '..'), m)).join(' og ')}`);
} else if (fs.existsSync(swaConfigKilde)) {
    // SWA leser staticwebapp.config.json fra app_location — som er frontend/,
    // ikke repo-roten. Kopien i roten er derfor bare til lesing og lokal
    // referanse; det er den i frontend/ plattformen faktisk bruker.
    //
    // Sto den bare i roten, ble hele fila ignorert i stillhet: ingen
    // ruteregler, ingen globale headere, og innloggingen falt tilbake til
    // SWA sin innebygde AAD-provider mot /common/. Alt så ut til å virke.
    for (const m of swaMal) fs.copyFileSync(swaConfigKilde, m);
    console.log(`Kopierte staticwebapp.config.${miljo}.json → ${swaMal.map(m => path.relative(path.join(__dirname, '..'), m)).join(' og ')}`);
} else if (miljo !== 'lokal') {
    console.warn(`ADVARSEL: ${swaConfigKilde} finnes ikke — beholder eksisterende staticwebapp.config.json`);
}
