/**
 * Masterdatakatalogen i demonstratoren (lib/masterdata-katalog.js).
 *
 * - Katalogen er gyldig i seg selv (nøkkel, koblinger, maler).
 * - Feltene på person og enhet er kolonner Skjema faktisk kopierer fra
 *   FHSMasterdata (`KOLONNER` i hr-fra-masterdata.js), ikke funnet opp her.
 * - Emneposten bygges fra den formen `radTilEmne` gir.
 * - finn(): filter, mal, tilgang og feil, med leserne stubbet.
 *
 * Kjøres med:  node api/test/masterdata-katalog.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const kat = require('../src/lib/masterdata-katalog');
const { KOLONNER } = require('../src/lib/hr-fra-masterdata');
const { radTilEmne } = require('../src/lib/emner-storage');

const felt = (t) => kat.KATALOG.find(x => x.navn === t).felt.map(f => f.feltnavn);

(async () => {
    // ── Katalogen ──
    sjekk('katalogen er gyldig', kat.sjekkKatalog(), []);
    const kopi = JSON.parse(JSON.stringify(kat.KATALOG));
    kopi[0].nokkel = 'Finnes';
    kopi[1].felt[4].refererer = 'kontoplan';
    kopi[2].standardvisning = '{Navn} {Mangler}';
    kopi[4].felt[0].klasse = 'HEMMELIG';
    kopi[4].id = kopi[0].id;
    sjekk('sjekkKatalog finner feilene', kat.sjekkKatalog(kopi), [
        'emne: nøkkelen Finnes er ikke et felt',
        'person.AvdelingObjid: refererer ukjent type kontoplan',
        'enhet.standardvisning: Mangler: typen enhet har ikke feltet Mangler',
        'land: id md-0001 er brukt før',
        'land: nøkkelen Kode (HEMMELIG) er skjult for anonym',
        'land: nøkkelen Kode (HEMMELIG) er skjult for innlogget',
        'land.Kode: ukjent klasse HEMMELIG'
    ]);

    // ── Kontrakten mot FHSMasterdata ──
    sjekk('person: bare kolonner Skjema kopierer', felt('person').filter(f => !KOLONNER.Ansatte.includes(f)), []);
    sjekk('enhet: bare kolonner Skjema kopierer', felt('enhet').filter(f => !KOLONNER.Enheter.includes(f)), []);
    // Emnet: kolonnene i FHSMasterdata sin `Emner`. Lærerlistene kommer fra
    // `Laerere` der, samlet per emne slik Skjema gjør det i dag.
    sjekk('emne: kolonnenavnene fra FHSMasterdata', felt('emne').filter(f => !require('../src/lib/fs-fra-masterdata').KOLONNER.Emner.includes(f)), ['Laerere', 'Hovedlaerere']);
    sjekk('ingen PersonId eller Ansattnummer (står ikke i kontrakten)', felt('person').filter(f => /PersonId|Ansattnummer/.test(f)), []);

    // ── Emneposten fra den ekte radformen ──
    const rad = radTilEmne({ partitionKey: '26H', rowKey: 'BAING100-1', EK: 'BAING100', VK: '1', EN: 'Ingeniørfag', SK: 'BAING', SN: 'Bachelor', C: 'KS',
        Larere: JSON.stringify([{ FN: 'Ola', EN: 'N', EP: 'Ola@mil.no' }]), Hovedlarere: JSON.stringify([{ FN: 'Kari', EN: 'L', EP: 'kari@mil.no' }]), LU: '- kan' });
    const emne = kat.emnePost(rad);
    sjekk('EmneId har formen nedtrekket lagrer', emne.EmneId, '26H|BAING100-1');
    sjekk('lærerne som små e-poster, hovedlærer med', emne.Laerere, ['ola@mil.no', 'kari@mil.no']);
    sjekk('emneposten har akkurat katalogens felt', Object.keys(emne), felt('emne'));
    sjekk('personposten har akkurat katalogens felt', Object.keys(kat.personPost({})), felt('person'));
    sjekk('enhetsposten har akkurat katalogens felt', Object.keys(kat.enhetPost({})), felt('enhet'));
    sjekk('OverordnedeOrgLedd fra JSON-tekst', kat.enhetPost({ OverordnedeOrgLedd: '["1","2"]' }).OverordnedeOrgLedd, ['1', '2']);
    sjekk('OverordnedeOrgLedd ødelagt gir tom liste', kat.enhetPost({ OverordnedeOrgLedd: '[' }).OverordnedeOrgLedd, []);
    const studenter = kat.studentPoster([
        { Termin: '26H', EmneId: 'BAING100-1', EP: 'Per@mil.no', FN: 'Per', EN: 'S' },
        { Termin: '26H', EmneId: 'BAING200-1', EP: 'per@mil.no', FN: 'Per', EN: 'S' },
        { Termin: '26H', EmneId: 'BAING200-1', EP: 'per@mil.no', FN: 'Per', EN: 'S' },
        { Termin: '26H', EmneId: 'X-1', EP: '', FN: 'Uten', EN: 'Epost' }
    ]);
    sjekk('én post per student, emnene samlet', studenter, [{ Epost: 'per@mil.no', Fornavn: 'Per', Etternavn: 'S', Emner: ['26H|BAING100-1', '26H|BAING200-1'] }]);
    sjekk('studentposten har akkurat katalogens felt', Object.keys(studenter[0]), felt('student'));

    // ── finn() ──
    const lest = [];
    const lesere = {
        emne: async () => { lest.push('emne'); return [emne, kat.emnePost({ ...rad, EK: 'AAA', Termin: '26V', Larere: [], Hovedlarere: [] })]; },
        person: async () => { lest.push('person'); return [kat.personPost({ Epost: 'ola@mil.no', Fornavn: 'Ola', Etternavn: 'N', AvdelingObjid: '100' })]; },
        enhet: async () => { lest.push('enhet'); return [kat.enhetPost({ Objid: '100', Navn: 'Krigsskolen', KortBetegnelse: 'KS' })]; },
        student: async () => { lest.push('student'); return studenter; },
        land: async () => { lest.push('land'); return [{ Kode: 'NO', Navn: 'Norge' }, { Kode: 'SE', Navn: 'Sverige' }]; }
    };
    const finn = (o) => kat.finn(o, { lesere });

    let r = await finn({ type: 'emne', filter: 'Laerere = $bruker', bruker: 'OLA@mil.no' });
    sjekk('finn: lærerens emner', r.poster.map(p => p.verdi), ['26H|BAING100-1']);
    sjekk('finn: visningen fra standardvisning', r.poster[0].visning, 'BAING100-1 Ingeniørfag (26H)');
    r = await finn({ type: 'emne' });
    sjekk('finn: sortert på termin, vår før høst', r.poster.map(p => p.verdi), ['26V|AAA-1', '26H|BAING100-1']);
    sjekk('finn: antall', r.antall, 2);
    r = await finn({ type: 'emne', maks: 1 });
    sjekk('finn: maks kutter postene, ikke antallet', [r.poster.length, r.antall], [1, 2]);
    r = await finn({ type: 'student', filter: 'Emner = {1-01}', felt: { '1-01': { verdi: '26H|BAING200-1', type: 'emne' } } });
    sjekk('finn: studentene på emnet i et skjemafelt', r.poster.map(p => p.verdi), ['per@mil.no']);
    r = await finn({ type: 'emne', filter: 'EmneId = {1-01} og Laerere.AvdelingObjid.Navn = "Krigsskolen"', felt: { '1-01': { verdi: '26H|BAING100-1' } } });
    sjekk('finn: kobling i to ledd', r.poster.length, 1);
    r = await finn({ type: 'land', mal: '{Kode}: {Navn}' });
    sjekk('finn: egen mal', r.poster.map(p => p.visning), ['NO: Norge', 'SE: Sverige']);
    lest.length = 0;
    await finn({ type: 'land' });
    sjekk('finn: land leser bare land', lest.sort(), ['land']);
    lest.length = 0;
    await finn({ type: 'emne', filter: 'Laerere = $bruker', bruker: 'ola@mil.no' });
    sjekk('finn: $bruker alene trenger ingen personer', lest.sort(), ['emne']);
    lest.length = 0;
    await finn({ type: 'emne', filter: 'CampusKode = $bruker.AvdelingObjid.KortBetegnelse', bruker: 'ola@mil.no' });
    sjekk('finn: $bruker.Felt leser stien den går', lest.sort(), ['emne', 'enhet', 'person']);
    lest.length = 0;
    await finn({ type: 'enhet', mal: '{Navn} {OverordnedeOrgLedd.Navn}' });
    sjekk('finn: malen teller med', lest.sort(), ['enhet']);
    lest.length = 0;
    await finn({ type: 'student', filter: 'Emner.Laerere.AvdelingObjid = "100"' });
    sjekk('finn: sti i tre ledd', lest.sort(), ['emne', 'person', 'student']);
    lest.length = 0;
    await finn({ type: 'land', filter: 'Kode = {1-01}.Emnekode', felt: { '1-01': { verdi: '26H|BAING100-1', type: 'emne' } } });
    sjekk('finn: {ref}.Felt leser skjemafeltets type', lest.sort(), ['emne', 'land']);
    r = await finn({ type: 'emne', filter: 'Emnekode = {1-01}.Emnekode', felt: { '1-01': { verdi: '26h|baing100-1', type: 'emne' } } });
    sjekk('finn: oppslaget på nøkkelen skiller ikke store og små bokstaver', r.poster.map(p => p.verdi), ['26H|BAING100-1']);
    r = await finn({ type: 'person', filter: 'AvdelingObjid = $bruker.AvdelingObjid', bruker: '  ola@mil.no ' });
    sjekk('finn: $bruker trimmes før oppslaget', r.antall, 1);

    // Feil er synlige, aldri en stille tom liste
    r = await finn({ type: 'emne', filter: 'Emnekod = "x"' });
    sjekk('finn: ukjent felt gir feil', r.feil, ['Emnekod: typen emne har ikke feltet Emnekod']);
    r = await finn({ type: 'emne', filter: 'Emnekode = ' });
    sjekk('finn: syntaksfeil gir feil', r.feil.length === 1 && /sluttet/.test(r.feil[0]), true);
    r = await finn({ type: 'land', mal: '{Navnet}' });
    sjekk('finn: ukjent felt i malen gir feil', r.feil, ['Malen: Navnet: typen land har ikke feltet Navnet']);
    r = await finn({ type: 'kontoplan' });
    sjekk('finn: ukjent type', r.feil, ['Ukjent type kontoplan']);

    // Tilgang: filteret ser alt, visningen bare det seeren får
    r = await finn({ type: 'person', seer: 'anonym' });
    sjekk('anonym: person vises ikke', [r.poster.length, typeof r.tilgang], [0, 'string']);
    r = await finn({ type: 'student', seer: 'anonym' });
    sjekk('anonym: student vises ikke', r.poster.length, 0);
    r = await finn({ type: 'person', seer: 'innlogget', filter: 'AvdelingObjid = "100"' });
    sjekk('innlogget: filteret ser avdelingen', r.poster.length, 1);
    sjekk('… men ser bare navn og e-post (04.12.2026)', Object.keys(r.poster[0].felt), ['Epost', 'Fornavn', 'Etternavn', 'Navn']);
    r = await finn({ type: 'person', seer: 'admin' });
    sjekk('admin: hele posten', Object.keys(r.poster[0].felt), felt('person'));
    r = await finn({ type: 'person', seer: 'innlogget', mal: '{Fornavn} {AvdelingObjid.Navn} {AvdelingNavn}' });
    sjekk('innlogget: malen viser ikke PERSON-felt, heller ikke koblingen', r.poster[0].visning, 'Ola');
    r = await finn({ type: 'emne', seer: 'anonym', filter: 'Laerere = "ola@mil.no"' });
    sjekk('anonym: filteret ser lærerne', r.poster.length, 1);
    sjekk('… men lærerne er borte fra posten', ['Laerere', 'Hovedlaerere'].filter(f => f in r.poster[0].felt), []);
    sjekk('… og emnefeltene står', r.poster[0].felt.Emnekode, 'BAING100');
    r = await finn({ type: 'emne', seer: 'anonym', mal: '{Emnekode} {Laerere} {Laerere.Fornavn}' });
    sjekk('anonym: malen viser ikke personfelt, heller ikke gjennom koblingen', r.poster.map(p => p.visning), ['AAA', 'BAING100']);
    r = await finn({ type: 'emne', seer: 'innlogget', mal: '{Laerere}|{Laerere.Fornavn}|{Laerere.AvdelingObjid.Navn}' });
    sjekk('innlogget: lærernes e-post og navn, ikke avdelingen', r.poster.map(p => p.visning), ['||', 'ola@mil.no, kari@mil.no|Ola|']);
    r = await finn({ type: 'emne', seer: 'hvemsomhelst' });
    sjekk('ukjent seer', r.feil, ['Ukjent seer hvemsomhelst']);
    r = await finn({ type: 'emne' });
    sjekk('standard seer er innlogget', 'Laerere' in r.poster[0].felt && !('x' in r.poster[0].felt), true);

    const kopi2 = JSON.parse(JSON.stringify(kat.KATALOG));
    kopi2[0].tilgang = { anonym: ['ID'], innlogget: ['ÅPEN', 'TULL'] };
    delete kopi2[4].tilgang.innlogget;
    sjekk('sjekkKatalog: tilgangen', kat.sjekkKatalog(kopi2), [
        'emne: nøkkelen EmneId (ÅPEN) er skjult for anonym',
        'emne: tilgang.innlogget har ukjent klasse TULL',
        'land: tilgang.innlogget mangler'
    ]);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
