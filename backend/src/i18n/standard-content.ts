import { cleanTranslations, type ContentTranslation, type ContentTranslations } from './content.js';
import { TRANSLATED_LANGUAGES } from './language.js';

/**
 * German and Albanian for the catalogue MISK starts with (D131): the demo's trades, services, tasks and plans. Migration
 * 0056 gave every existing row with one of these English texts its translations, and the demo data uses them too. The
 * team translates anything else in the control panel. A test checks the migration lists exactly these texts.
 */
export const STANDARD_TEXTS: Record<string, { de: string; sq: string }> = {
  // Trades
  Gardening: { de: 'Gartenarbeit', sq: 'Kopshtari' },
  Handyman: { de: 'Handwerker', sq: 'Mjeshtër' },
  Plumbing: { de: 'Sanitär', sq: 'Hidraulikë' },
  Electrical: { de: 'Elektrik', sq: 'Punë elektrike' },
  Cleaning: { de: 'Reinigung', sq: 'Pastrim' },
  Painting: { de: 'Malerarbeiten', sq: 'Lyerje' },
  'Pool care': { de: 'Poolpflege', sq: 'Kujdesi për pishinën' },
  // Services and their descriptions
  'Lawn mowing': { de: 'Rasenmähen', sq: 'Kositja e barit' },
  'Mow, edge and clear the clippings': {
    de: 'Mähen, Kanten schneiden und Schnittgut entfernen',
    sq: 'Kositje, prerje e skajeve dhe pastrim i barit të prerë',
  },
  'Hedge trimming': { de: 'Heckenschnitt', sq: 'Krasitja e gardhit' },
  'Shape hedges and bushes, waste taken away': {
    de: 'Hecken und Sträucher in Form schneiden, Grünschnitt wird mitgenommen',
    sq: 'Formësim i gardheve dhe shkurreve, mbetjet merren me vete',
  },
  'Garden clean-up': { de: 'Garten aufräumen', sq: 'Pastrimi i kopshtit' },
  'Weeding, leaves and flower beds tidied': {
    de: 'Unkraut jäten, Laub entfernen und Blumenbeete herrichten',
    sq: 'Heqja e barërave të këqija dhe gjetheve, rregullimi i lulishteve',
  },
  Planting: { de: 'Bepflanzung', sq: 'Mbjellje' },
  'Flowers, shrubs or small trees planted': {
    de: 'Blumen, Sträucher oder kleine Bäume gepflanzt',
    sq: 'Mbjellje lulesh, shkurresh ose pemësh të vogla',
  },
  'Furniture assembly': { de: 'Möbelmontage', sq: 'Montimi i mobiljeve' },
  'Wardrobes, beds, shelves and more': { de: 'Schränke, Betten, Regale und mehr', sq: 'Dollapë, shtretër, rafte e të tjera' },
  'TV & shelf mounting': { de: 'TV- und Regalmontage', sq: 'Montimi i televizorit dhe rafteve' },
  'Wall mounting with cables hidden': { de: 'Wandmontage mit versteckten Kabeln', sq: 'Montim në mur me kabllo të fshehura' },
  'Small repairs': { de: 'Kleinreparaturen', sq: 'Riparime të vogla' },
  'Doors, handles, hinges, silicone': { de: 'Türen, Griffe, Scharniere, Silikon', sq: 'Dyer, doreza, mentesha, silikon' },
  'Handyman by the hour': { de: 'Handwerker auf Stundenbasis', sq: 'Mjeshtër me orë' },
  'A list of small jobs, paid per hour': { de: 'Mehrere kleine Arbeiten, bezahlt pro Stunde', sq: 'Disa punë të vogla, me pagesë për orë' },
  'Leak repair': { de: 'Leckreparatur', sq: 'Riparimi i rrjedhjeve' },
  'Find and fix leaking pipes and joints': {
    de: 'Undichte Rohre und Verbindungen finden und abdichten',
    sq: 'Gjetja dhe riparimi i tubave dhe lidhjeve që rrjedhin',
  },
  'Tap replacement': { de: 'Wasserhahn austauschen', sq: 'Ndërrimi i rubinetit' },
  'Kitchen or bathroom tap swapped': { de: 'Armatur in Küche oder Bad ausgetauscht', sq: 'Ndërrim i rubinetit të kuzhinës ose banjës' },
  'Drain unblocking': { de: 'Abflussreinigung', sq: 'Zhbllokimi i kanaleve' },
  'Sinks, showers and toilets cleared': {
    de: 'Waschbecken, Duschen und Toiletten wieder frei',
    sq: 'Lavamanë, dushe dhe tualete të zhbllokuara',
  },
  'Light fitting': { de: 'Leuchtenmontage', sq: 'Montimi i ndriçuesve' },
  'Install or replace ceiling lights': { de: 'Deckenleuchten anbringen oder austauschen', sq: 'Instalim ose ndërrim i dritave të tavanit' },
  'Socket install': { de: 'Steckdosen installieren', sq: 'Instalimi i prizave' },
  'New or replacement sockets and switches': {
    de: 'Neue oder Ersatz-Steckdosen und Schalter',
    sq: 'Priza dhe çelësa të rinj ose zëvendësues',
  },
  'Fault finding': { de: 'Fehlersuche', sq: 'Gjetja e defekteve' },
  'Tripping fuses and dead circuits': {
    de: 'Auslösende Sicherungen und Stromkreise ohne Strom',
    sq: 'Siguresa që bien dhe qarqe pa rrymë',
  },
  'Home cleaning': { de: 'Wohnungsreinigung', sq: 'Pastrimi i shtëpisë' },
  'Kitchen, bathrooms, floors and dusting': {
    de: 'Küche, Bäder, Böden und Staubwischen',
    sq: 'Kuzhina, banjat, dyshemetë dhe fshirja e pluhurit',
  },
  'Deep cleaning': { de: 'Grundreinigung', sq: 'Pastrim i thellë' },
  'Top-to-bottom, inside cupboards and appliances': {
    de: 'Von oben bis unten, auch in Schränken und Geräten',
    sq: 'Nga lart poshtë, edhe brenda dollapëve dhe pajisjeve',
  },
  'Window cleaning': { de: 'Fensterreinigung', sq: 'Larja e dritareve' },
  'Inside and out, frames included': { de: 'Innen und außen, Rahmen inklusive', sq: 'Brenda dhe jashtë, përfshirë kornizat' },
  'Room painting': { de: 'Zimmer streichen', sq: 'Lyerja e dhomës' },
  'Walls and ceiling of one room, paint included': {
    de: 'Wände und Decke eines Zimmers, Farbe inklusive',
    sq: 'Muret dhe tavani i një dhome, me bojën të përfshirë',
  },
  'Wall touch-up': { de: 'Wandausbesserung', sq: 'Rregullimi i mureve' },
  'Patch holes and repaint marks': { de: 'Löcher füllen und Flecken überstreichen', sq: 'Mbushja e vrimave dhe rilyerja e njollave' },
  'Pool cleaning': { de: 'Poolreinigung', sq: 'Pastrimi i pishinës' },
  'Skim, vacuum and check the water': {
    de: 'Abschöpfen, absaugen und Wasser prüfen',
    sq: 'Pastrimi i sipërfaqes, thithja e papastërtive dhe kontrolli i ujit',
  },
  // Tasks the pro ticks off (D86)
  'Mow the lawn': { de: 'Rasen mähen', sq: 'Kositja e lëndinës' },
  'Edge the borders': { de: 'Rasenkanten schneiden', sq: 'Prerja e skajeve' },
  'Clear the clippings': { de: 'Schnittgut entfernen', sq: 'Pastrimi i barit të prerë' },
  'Trim the hedges and bushes': { de: 'Hecken und Sträucher schneiden', sq: 'Krasitja e gardheve dhe shkurreve' },
  'Shape the tops and sides': { de: 'Oberseiten und Seiten formen', sq: 'Formësimi i majave dhe anëve' },
  'Take the cuttings away': { de: 'Schnittgut mitnehmen', sq: 'Largimi i mbetjeve të prera' },
  'Weed the beds': { de: 'Beete jäten', sq: 'Heqja e barërave të këqija' },
  'Rake the leaves': { de: 'Laub rechen', sq: 'Mbledhja e gjetheve' },
  'Tidy the flower beds': { de: 'Blumenbeete herrichten', sq: 'Rregullimi i lulishteve' },
  'Take the green waste away': { de: 'Grünabfall mitnehmen', sq: 'Largimi i mbetjeve të gjelbra' },
  'Dig the planting holes': { de: 'Pflanzlöcher graben', sq: 'Hapja e gropave për mbjellje' },
  'Plant and water': { de: 'Pflanzen und gießen', sq: 'Mbjellja dhe ujitja' },
  'Clear the soil away': { de: 'Erde wegräumen', sq: 'Largimi i dheut' },
  'Find the leak': { de: 'Leck finden', sq: 'Gjetja e rrjedhjes' },
  'Fix the pipe or joint': { de: 'Rohr oder Verbindung reparieren', sq: 'Riparimi i tubit ose i lidhjes' },
  'Check for drips': { de: 'Auf Tropfen prüfen', sq: 'Kontrolli për pikime' },
  Kitchen: { de: 'Küche', sq: 'Kuzhina' },
  Bathrooms: { de: 'Bäder', sq: 'Banjat' },
  Floors: { de: 'Böden', sq: 'Dyshemetë' },
  Dusting: { de: 'Staubwischen', sq: 'Fshirja e pluhurit' },
  'Inside the windows': { de: 'Fenster innen', sq: 'Dritaret nga brenda' },
  'Outside the windows': { de: 'Fenster außen', sq: 'Dritaret nga jashtë' },
  'Frames and sills': { de: 'Rahmen und Fensterbänke', sq: 'Kornizat dhe parvazet' },
  'Cover and tape': { de: 'Abdecken und abkleben', sq: 'Mbulimi dhe ngjitja me shirit' },
  'Paint the walls': { de: 'Wände streichen', sq: 'Lyerja e mureve' },
  'Paint the ceiling': { de: 'Decke streichen', sq: 'Lyerja e tavanit' },
  'Clean up': { de: 'Aufräumen', sq: 'Pastrimi në fund' },
  // Plans, their tasks and extras
  'Lawn care': { de: 'Rasenpflege', sq: 'Kujdesi për lëndinën' },
  'Full garden care': { de: 'Komplette Gartenpflege', sq: 'Kujdes i plotë për kopshtin' },
  'Handyman on call': { de: 'Handwerker auf Abruf', sq: 'Mjeshtër në dispozicion' },
  Mow: { de: 'Mähen', sq: 'Kositja' },
  Edge: { de: 'Kanten schneiden', sq: 'Prerja e skajeve' },
  'Blow paths': { de: 'Wege freiblasen', sq: 'Pastrimi i shtigjeve me fryrëse' },
  Lawn: { de: 'Rasen', sq: 'Lëndina' },
  'Beds & weeding': { de: 'Beete & Unkraut jäten', sq: 'Lulishtet & barërat e këqija' },
  Hedges: { de: 'Hecken', sq: 'Gardhet e gjelbra' },
  'Watering check': { de: 'Bewässerung prüfen', sq: 'Kontrolli i ujitjes' },
  '1 h per visit': { de: '1 Std. pro Besuch', sq: '1 orë për vizitë' },
  Assembly: { de: 'Montage', sq: 'Montim' },
  'Odd jobs': { de: 'Kleinarbeiten', sq: 'Punë të ndryshme' },
  'Seasonal pruning': { de: 'Saisonaler Rückschnitt', sq: 'Krasitje sezonale' },
  'Oven cleaning': { de: 'Backofenreinigung', sq: 'Pastrimi i furrës' },
  'Same-day priority': { de: 'Vorrang am selben Tag', sq: 'Përparësi brenda ditës' },
};

/** The standard translations of one row's English texts, in the form the `translations` column keeps. */
export function standardTranslations(row: {
  name: string | null;
  description?: string | null;
  addonName?: string | null;
  tasks?: readonly string[];
}): ContentTranslations {
  const out: ContentTranslations = {};
  for (const code of TRANSLATED_LANGUAGES) {
    const of = (english: string | null | undefined) => (english ? STANDARD_TEXTS[english]?.[code] : undefined);
    const translation: ContentTranslation = {
      name: of(row.name),
      description: of(row.description),
      addonName: of(row.addonName),
      tasks: Object.fromEntries((row.tasks ?? []).flatMap((task) => (of(task) ? [[task, of(task) ?? '']] : []))),
    };
    out[code] = translation;
  }
  return cleanTranslations(out, row.tasks ?? null);
}
