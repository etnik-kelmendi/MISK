-- Up Migration
-- D131: content in the reader's language. Trades, services and plans keep the team's English texts and, beside them, their
-- German and Albanian translations, which the team edits in the control panel:
--   { "de": { "name": "…", "description": "…", "addonName": "…", "tasks": { "<English task>": "…" } }, "sq": { … } }
-- Tasks are keyed by their English text, as bookings and plans copy the English tasks and names when they are made. The
-- API looks the English text up and answers in the language the app asks for, English where there is no translation.
ALTER TABLE categories ADD COLUMN translations jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(translations) = 'object');
ALTER TABLE services ADD COLUMN translations jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(translations) = 'object');
ALTER TABLE plans ADD COLUMN translations jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(translations) = 'object');

-- What a message in the app says, as a message key and its values (names, amounts, times), so the inbox shows it in the
-- language the app is in when it is read. `body` keeps the English text, as sent by text message and email.
ALTER TABLE inbox ADD COLUMN message jsonb CHECK (message IS NULL OR jsonb_typeof(message) = 'object');

-- The catalogue MISK starts with, translated (backend/src/i18n/standard-content.ts lists the same texts). Rows that still
-- have one of these English texts get its translations; the team translates the rest in the control panel.
CREATE TEMPORARY TABLE standard_texts (en text PRIMARY KEY, de text NOT NULL, sq text NOT NULL) ON COMMIT DROP;
INSERT INTO standard_texts (en, de, sq) VALUES
  ('Gardening', 'Gartenarbeit', 'Kopshtari'),
  ('Handyman', 'Handwerker', 'Mjeshtër'),
  ('Plumbing', 'Sanitär', 'Hidraulikë'),
  ('Electrical', 'Elektrik', 'Punë elektrike'),
  ('Cleaning', 'Reinigung', 'Pastrim'),
  ('Painting', 'Malerarbeiten', 'Lyerje'),
  ('Pool care', 'Poolpflege', 'Kujdesi për pishinën'),
  ('Lawn mowing', 'Rasenmähen', 'Kositja e barit'),
  ('Mow, edge and clear the clippings', 'Mähen, Kanten schneiden und Schnittgut entfernen', 'Kositje, prerje e skajeve dhe pastrim i barit të prerë'),
  ('Hedge trimming', 'Heckenschnitt', 'Krasitja e gardhit'),
  ('Shape hedges and bushes, waste taken away', 'Hecken und Sträucher in Form schneiden, Grünschnitt wird mitgenommen', 'Formësim i gardheve dhe shkurreve, mbetjet merren me vete'),
  ('Garden clean-up', 'Garten aufräumen', 'Pastrimi i kopshtit'),
  ('Weeding, leaves and flower beds tidied', 'Unkraut jäten, Laub entfernen und Blumenbeete herrichten', 'Heqja e barërave të këqija dhe gjetheve, rregullimi i lulishteve'),
  ('Planting', 'Bepflanzung', 'Mbjellje'),
  ('Flowers, shrubs or small trees planted', 'Blumen, Sträucher oder kleine Bäume gepflanzt', 'Mbjellje lulesh, shkurresh ose pemësh të vogla'),
  ('Furniture assembly', 'Möbelmontage', 'Montimi i mobiljeve'),
  ('Wardrobes, beds, shelves and more', 'Schränke, Betten, Regale und mehr', 'Dollapë, shtretër, rafte e të tjera'),
  ('TV & shelf mounting', 'TV- und Regalmontage', 'Montimi i televizorit dhe rafteve'),
  ('Wall mounting with cables hidden', 'Wandmontage mit versteckten Kabeln', 'Montim në mur me kabllo të fshehura'),
  ('Small repairs', 'Kleinreparaturen', 'Riparime të vogla'),
  ('Doors, handles, hinges, silicone', 'Türen, Griffe, Scharniere, Silikon', 'Dyer, doreza, mentesha, silikon'),
  ('Handyman by the hour', 'Handwerker auf Stundenbasis', 'Mjeshtër me orë'),
  ('A list of small jobs, paid per hour', 'Mehrere kleine Arbeiten, bezahlt pro Stunde', 'Disa punë të vogla, me pagesë për orë'),
  ('Leak repair', 'Leckreparatur', 'Riparimi i rrjedhjeve'),
  ('Find and fix leaking pipes and joints', 'Undichte Rohre und Verbindungen finden und abdichten', 'Gjetja dhe riparimi i tubave dhe lidhjeve që rrjedhin'),
  ('Tap replacement', 'Wasserhahn austauschen', 'Ndërrimi i rubinetit'),
  ('Kitchen or bathroom tap swapped', 'Armatur in Küche oder Bad ausgetauscht', 'Ndërrim i rubinetit të kuzhinës ose banjës'),
  ('Drain unblocking', 'Abflussreinigung', 'Zhbllokimi i kanaleve'),
  ('Sinks, showers and toilets cleared', 'Waschbecken, Duschen und Toiletten wieder frei', 'Lavamanë, dushe dhe tualete të zhbllokuara'),
  ('Light fitting', 'Leuchtenmontage', 'Montimi i ndriçuesve'),
  ('Install or replace ceiling lights', 'Deckenleuchten anbringen oder austauschen', 'Instalim ose ndërrim i dritave të tavanit'),
  ('Socket install', 'Steckdosen installieren', 'Instalimi i prizave'),
  ('New or replacement sockets and switches', 'Neue oder Ersatz-Steckdosen und Schalter', 'Priza dhe çelësa të rinj ose zëvendësues'),
  ('Fault finding', 'Fehlersuche', 'Gjetja e defekteve'),
  ('Tripping fuses and dead circuits', 'Auslösende Sicherungen und Stromkreise ohne Strom', 'Siguresa që bien dhe qarqe pa rrymë'),
  ('Home cleaning', 'Wohnungsreinigung', 'Pastrimi i shtëpisë'),
  ('Kitchen, bathrooms, floors and dusting', 'Küche, Bäder, Böden und Staubwischen', 'Kuzhina, banjat, dyshemetë dhe fshirja e pluhurit'),
  ('Deep cleaning', 'Grundreinigung', 'Pastrim i thellë'),
  ('Top-to-bottom, inside cupboards and appliances', 'Von oben bis unten, auch in Schränken und Geräten', 'Nga lart poshtë, edhe brenda dollapëve dhe pajisjeve'),
  ('Window cleaning', 'Fensterreinigung', 'Larja e dritareve'),
  ('Inside and out, frames included', 'Innen und außen, Rahmen inklusive', 'Brenda dhe jashtë, përfshirë kornizat'),
  ('Room painting', 'Zimmer streichen', 'Lyerja e dhomës'),
  ('Walls and ceiling of one room, paint included', 'Wände und Decke eines Zimmers, Farbe inklusive', 'Muret dhe tavani i një dhome, me bojën të përfshirë'),
  ('Wall touch-up', 'Wandausbesserung', 'Rregullimi i mureve'),
  ('Patch holes and repaint marks', 'Löcher füllen und Flecken überstreichen', 'Mbushja e vrimave dhe rilyerja e njollave'),
  ('Pool cleaning', 'Poolreinigung', 'Pastrimi i pishinës'),
  ('Skim, vacuum and check the water', 'Abschöpfen, absaugen und Wasser prüfen', 'Pastrimi i sipërfaqes, thithja e papastërtive dhe kontrolli i ujit'),
  ('Mow the lawn', 'Rasen mähen', 'Kositja e lëndinës'),
  ('Edge the borders', 'Rasenkanten schneiden', 'Prerja e skajeve'),
  ('Clear the clippings', 'Schnittgut entfernen', 'Pastrimi i barit të prerë'),
  ('Trim the hedges and bushes', 'Hecken und Sträucher schneiden', 'Krasitja e gardheve dhe shkurreve'),
  ('Shape the tops and sides', 'Oberseiten und Seiten formen', 'Formësimi i majave dhe anëve'),
  ('Take the cuttings away', 'Schnittgut mitnehmen', 'Largimi i mbetjeve të prera'),
  ('Weed the beds', 'Beete jäten', 'Heqja e barërave të këqija'),
  ('Rake the leaves', 'Laub rechen', 'Mbledhja e gjetheve'),
  ('Tidy the flower beds', 'Blumenbeete herrichten', 'Rregullimi i lulishteve'),
  ('Take the green waste away', 'Grünabfall mitnehmen', 'Largimi i mbetjeve të gjelbra'),
  ('Dig the planting holes', 'Pflanzlöcher graben', 'Hapja e gropave për mbjellje'),
  ('Plant and water', 'Pflanzen und gießen', 'Mbjellja dhe ujitja'),
  ('Clear the soil away', 'Erde wegräumen', 'Largimi i dheut'),
  ('Find the leak', 'Leck finden', 'Gjetja e rrjedhjes'),
  ('Fix the pipe or joint', 'Rohr oder Verbindung reparieren', 'Riparimi i tubit ose i lidhjes'),
  ('Check for drips', 'Auf Tropfen prüfen', 'Kontrolli për pikime'),
  ('Kitchen', 'Küche', 'Kuzhina'),
  ('Bathrooms', 'Bäder', 'Banjat'),
  ('Floors', 'Böden', 'Dyshemetë'),
  ('Dusting', 'Staubwischen', 'Fshirja e pluhurit'),
  ('Inside the windows', 'Fenster innen', 'Dritaret nga brenda'),
  ('Outside the windows', 'Fenster außen', 'Dritaret nga jashtë'),
  ('Frames and sills', 'Rahmen und Fensterbänke', 'Kornizat dhe parvazet'),
  ('Cover and tape', 'Abdecken und abkleben', 'Mbulimi dhe ngjitja me shirit'),
  ('Paint the walls', 'Wände streichen', 'Lyerja e mureve'),
  ('Paint the ceiling', 'Decke streichen', 'Lyerja e tavanit'),
  ('Clean up', 'Aufräumen', 'Pastrimi në fund'),
  ('Lawn care', 'Rasenpflege', 'Kujdesi për lëndinën'),
  ('Full garden care', 'Komplette Gartenpflege', 'Kujdes i plotë për kopshtin'),
  ('Handyman on call', 'Handwerker auf Abruf', 'Mjeshtër në dispozicion'),
  ('Mow', 'Mähen', 'Kositja'),
  ('Edge', 'Kanten schneiden', 'Prerja e skajeve'),
  ('Blow paths', 'Wege freiblasen', 'Pastrimi i shtigjeve me fryrëse'),
  ('Lawn', 'Rasen', 'Lëndina'),
  ('Beds & weeding', 'Beete & Unkraut jäten', 'Lulishtet & barërat e këqija'),
  ('Hedges', 'Hecken', 'Gardhet e gjelbra'),
  ('Watering check', 'Bewässerung prüfen', 'Kontrolli i ujitjes'),
  ('1 h per visit', '1 Std. pro Besuch', '1 orë për vizitë'),
  ('Assembly', 'Montage', 'Montim'),
  ('Odd jobs', 'Kleinarbeiten', 'Punë të ndryshme'),
  ('Seasonal pruning', 'Saisonaler Rückschnitt', 'Krasitje sezonale'),
  ('Oven cleaning', 'Backofenreinigung', 'Pastrimi i furrës'),
  ('Same-day priority', 'Vorrang am selben Tag', 'Përparësi brenda ditës');

UPDATE categories c
SET translations = jsonb_build_object('de', jsonb_build_object('name', st.de), 'sq', jsonb_build_object('name', st.sq))
FROM standard_texts st
WHERE st.en = c.name AND c.translations = '{}';

UPDATE services s
SET translations = (
  SELECT COALESCE(jsonb_object_agg(l.code, l.fields), '{}')
  FROM (
    SELECT code, jsonb_strip_nulls(jsonb_build_object(
      'name', (SELECT CASE code WHEN 'de' THEN st.de ELSE st.sq END FROM standard_texts st WHERE st.en = s.name),
      'description', (SELECT CASE code WHEN 'de' THEN st.de ELSE st.sq END FROM standard_texts st WHERE st.en = s.description),
      'tasks', (SELECT jsonb_object_agg(st.en, CASE code WHEN 'de' THEN st.de ELSE st.sq END)
                FROM standard_texts st WHERE st.en = ANY (s.tasks))
    )) AS fields
    FROM (VALUES ('de'), ('sq')) AS codes (code)
  ) l
  WHERE l.fields <> '{}'
)
WHERE s.translations = '{}'
  AND EXISTS (SELECT 1 FROM standard_texts st WHERE st.en = s.name OR st.en = s.description OR st.en = ANY (s.tasks));

UPDATE plans p
SET translations = (
  SELECT COALESCE(jsonb_object_agg(l.code, l.fields), '{}')
  FROM (
    SELECT code, jsonb_strip_nulls(jsonb_build_object(
      'name', (SELECT CASE code WHEN 'de' THEN st.de ELSE st.sq END FROM standard_texts st WHERE st.en = p.name),
      'addonName', (SELECT CASE code WHEN 'de' THEN st.de ELSE st.sq END FROM standard_texts st WHERE st.en = p.addon_name),
      'tasks', (SELECT jsonb_object_agg(st.en, CASE code WHEN 'de' THEN st.de ELSE st.sq END)
                FROM standard_texts st WHERE st.en = ANY (p.tasks))
    )) AS fields
    FROM (VALUES ('de'), ('sq')) AS codes (code)
  ) l
  WHERE l.fields <> '{}'
)
WHERE p.translations = '{}'
  AND EXISTS (SELECT 1 FROM standard_texts st WHERE st.en = p.name OR st.en = p.addon_name OR st.en = ANY (p.tasks));

-- Down Migration
ALTER TABLE inbox DROP COLUMN message;
ALTER TABLE plans DROP COLUMN translations;
ALTER TABLE services DROP COLUMN translations;
ALTER TABLE categories DROP COLUMN translations;
