/**
 * SWA-konfigurasjonen for preview, avledet av prod sin.
 *
 * Preview er en egen SWA i prod-tenanten, med egen Function App mot de ekte
 * dataene (docs/FORSLAG-PREVIEW-MILJO.md, besluttet 30.11.2026). Den skal se
 * ut som prod — samme innlogging, samme sikkerhetshoder, samme åpne ruter for
 * flytene som kaller tilbake — med ett unntak: **bare admin kommer inn.**
 *
 * Derfor ingen egen `staticwebapp.config.preview.json`. En kopi av prod ville
 * drevet fra prod den første gangen en rute ble lagt til der, og en rute som
 * mangler i preview er en flytkvittering som ikke kommer fram — uten at noe
 * sier fra. Her er preview prod med fire endringer:
 *
 *   1. Ruter som krever innlogging, krever `admin` i stedet.
 *   2. `/` (forsiden) krever `admin`. Den har ingen rolle i prod: den er en
 *      rewrite, og sidene bak den er åpne. Det er de ikke her.
 *   3. `/*` på slutten krever `admin`. Sidene står ikke i rutelista i prod,
 *      og er dermed åpne for alle; her fanges de av denne.
 *   4. Det som må nås av den som IKKE slipper inn, står åpent foran: siden
 *      for avvist tilgang, og ruta den logger avvisningen gjennom.
 *
 * De anonyme API-rutene står som i prod. De er åpne fordi en flyt, en
 * ekstern innsender eller plattformen (`/api/roller-swa`) har ingen
 * innlogging, og handleren har sin egen vakt. Å stramme dem inn her ville
 * stoppet flytkvitteringene — som er det preview finnes for å prøve.
 *
 * `admin`-rollen kommer fra `rolesSource` (`/api/roller-swa`), som leser
 * `ADMIN_UPNS` i preview sin Function App.
 */

const ADMIN = ['admin'];

/** Det som må nås av en innlogget bruker som ikke er admin. */
const ALLTID_NAABART = [
    { route: '/ingen-tilgang.html', allowedRoles: ['anonymous'] },
    { route: '/api/tilgang-avvist', allowedRoles: ['authenticated'] }
];

function previewKonfig(prod) {
    const k = JSON.parse(JSON.stringify(prod));
    k._kommentar = 'GENERERT av scripts/preview-swa-config.js fra staticwebapp.config.prod.json. '
        + 'Preview: som prod, men bare admin kommer inn. Ikke rediger — endre prod, eller regelen.';

    const ruter = (k.routes || []).map((r) => {
        const ny = { ...r };
        if (r.route === '/') ny.allowedRoles = ADMIN;
        else if (Array.isArray(r.allowedRoles) && r.allowedRoles.includes('authenticated')) {
            ny.allowedRoles = r.allowedRoles.map(x => (x === 'authenticated' ? 'admin' : x));
        }
        return ny;
    });
    const navn = new Set(ALLTID_NAABART.map(r => r.route));
    k.routes = [
        ...ALLTID_NAABART,
        ...ruter.filter(r => !navn.has(r.route)),
        { route: '/*', allowedRoles: ADMIN }
    ];
    return k;
}

module.exports = { previewKonfig, ALLTID_NAABART };
