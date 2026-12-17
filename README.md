# The Popps Food Guide — GitHub Pages Edition

Ein eigener privater Restaurantführer, optimiert für iPhones. **Kein ChatGPT-Konto für Mitglieder nötig.** GitHub Pages hostet die statische Oberfläche; Supabase Auth, Postgres und Storage übernehmen Anmeldung, gemeinsame Datenbank und private Fotos. Das Projekt ist bewusst ohne das bisherige ChatGPT-Sites-Hosting aufgebaut.

## Enthaltene Funktionen

- Eigene Registrierung mit Benutzername, E-Mail, Passwort und einmaligem Einladungscode; E-Mail-Bestätigung und Passwort-Reset.
- Administratorkonto mit einmaligem Bootstrap-Code; Admin-Bereich mit Einladungslinks und Sperren/Freigeben von Mitgliedern.
- Profile und Profilbilder.
- Gemeinsame Restaurantdatenbank mit Küche, Adresse, Karte, Suche, Filter und Sortierung.
- Ein Beitrag bzw. eine aktualisierbare 100-Punkte-Bewertung pro Person und Restaurant; gemeinsamer arithmetischer Durchschnitt. Unbewertete Beiträge werden nicht mitgezählt.
- Private persönliche Favoriten, Besuchsdatum, Preisniveau, Lieblingsgericht, Notizen und bis zu 12 Fotos pro Person/Restaurant.
- Nur Ersteller dürfen Restaurantstammdaten bearbeiten; Restaurants können nicht gelöscht werden, wenn weitere Nutzer Beiträge hinterlegt haben. Eigene Bewertungen lassen sich separat löschen.
- Responsive iPhone-Oberfläche mit App-Icon und Web-App-Manifest. Die Website kann in Safari zum Home-Bildschirm hinzugefügt werden.

## 1. Supabase vorbereiten

1. Unter [supabase.com](https://supabase.com/) ein eigenes Konto und ein **neues** Projekt erstellen. Eine passende EU-Region auswählen, wenn verfügbar.
2. Im Dashboard **SQL Editor → New query** öffnen. Den vollständigen Inhalt von `supabase/setup.sql` einfügen und einmal ausführen. Nicht in einem vorhandenen produktiven Projekt blind ausführen: Die Migration legt eigene Tabellen, Auth-Trigger, Funktionen und private Bildspeicher an. Sie ist für ein neues Projekt bestimmt.
3. Unter Authentication den E-Mail-Anbieter und die Registrierung/Bestätigung per E-Mail aktivieren. Die App-Registrierung erfordert zusätzlich immer einen gültigen Einladungscode.
4. Unter **Authentication → URL Configuration** die künftige GitHub-Pages-Adresse als **Site URL** sowie als erlaubte Redirect-URL eintragen, jeweils mit abschließendem Schrägstrich, z. B. `https://DEIN-GITHUB-NAME.github.io/popps-food-guide/`.
5. **Wichtig:** Für Benutzer außerhalb des Supabase-Projektteams benötigst du einen eigenen SMTP-Anbieter (im Supabase-Dashboard unter Auth/SMTP konfigurieren). Der Supabase-Standard-Maildienst ist für Tests vorgesehen und darf in der Standardeinstellung nur an Projektteam-Mitglieder versenden. E-Mail-Bestätigung und Passwort-Reset sind damit unabhängig von ChatGPT. SMTP-Zugangsdaten ausschließlich im Supabase-Dashboard hinterlegen. [SMTP-Anleitung](https://supabase.com/docs/guides/auth/auth-smtp).
6. In den Projekteinstellungen/Connect/API die öffentliche Projekt-URL und den **Publishable Key** (alternativ den alten `anon`-Key mit Role `anon`) kopieren. Prüfe, dass die Data API aktiviert und das Schema `public` zugänglich ist. Das SQL richtet die benötigten SELECT- und RPC-Berechtigungen explizit ein.

## 2. GitHub-Projekt veröffentlichen

Die ZIP entpacken; der Inhalt dieses Ordners ist das Repository.

1. In `docs/config.js` die beiden Platzhalter ersetzen:

   ```js
   window.POPPS_CONFIG = {
     supabaseUrl: "https://DEIN-PROJEKT.supabase.co",
     supabasePublishableKey: "sb_publishable_DEIN_KEY"
   };
   ```

   **Nie** den Datenbank-Passwort, SMTP-Zugang, GitHub-Token, Supabase `service_role` oder Secret Key in die Datei einsetzen. Der Publishable Key ist absichtlich öffentlich; die tatsächliche Autorisierung wird serverseitig durch die SQL-Rollen, RPCs und Row-Level Security erzwungen.

2. Auf [github.com/new](https://github.com/new) ein Repository, z.B. `popps-food-guide`, anlegen. Je nach GitHub-Tarif kann Pages ein öffentliches Repository erfordern. Die Website selbst ist öffentlich erreichbar, die Restaurantdaten sind nicht öffentlich und liegen nur in Supabase.
3. Alle Projektdateien hochladen bzw. committen. Ordnerstruktur beibehalten; `docs/index.html` muss unter `docs/` liegen.
4. Im Repository **Settings → Pages → Build and deployment → Deploy from a branch → main → /docs → Save** auswählen.
5. Die GitHub-Pages-Adresse öffnen. Konfiguration prüfen und den Supabase-Redirect ggf. exakt an die veröffentlichte URL anpassen.

Alternativ per Git:

```bash
git init
git add .
git commit -m "The Popps Food Guide"
git branch -M main
git remote add origin https://github.com/DEIN-GITHUB-NAME/popps-food-guide.git
git push -u origin main
```

Die Webseite lädt Supabase-JS über den offiziellen dokumentierten CDN-Einstieg. Kartendaten stammen von OpenStreetMap; die Adresssuche verwendet Nominatim. Beide benötigen Internetzugang.

## 3. Dein Administratorkonto erstellen

1. Im Supabase **SQL Editor** den Inhalt von `supabase/first-admin.sql` ausführen. Die Abfrage erzeugt einen einmalig verwendbaren und 24 Stunden gültigen privaten Admin-Einladungscode, sofern kein Admin oder offener Admin-Code existiert.
2. Code privat kopieren. **Nicht** im Repo speichern oder weitergeben. Optional vor Ausführung in der Abfrage die E-Mail-Bindung anstelle von `null` eintragen.
3. Deine GitHub-Pages-Website öffnen und **Konto mit Einladung erstellen** wählen.
4. Benutzername, E-Mail-Adresse, eigenes Passwort (mindestens 10 Zeichen) und Admin-Code eingeben. Bestätigungs-E-Mail öffnen, dann anmelden.
5. **Mein Profil** öffnen. Unter **Mitglieder einladen** werden für normale Mitglieder Einladungslinks erzeugt.

Falls der Code irrtümlich verloren geht, widerrufe den offenen Admin-Code als Projektinhaber im SQL-Editor, bevor du den Bootstrap erneut startest:

```sql
update public.invites set revoked_at=now()
where role='admin' and claimed_at is null and revoked_at is null;
```

Ein bereits verwendeter Admin-Code ist nicht wieder verwendbar; bei verlorenen Zugangsdaten den Passwort-Reset benutzen.

## 4. Weitere Mitglieder einladen

Als Admin in der App **Mein Profil → Mitglieder einladen → Einladungslink erstellen**. Optional eine E-Mail-Adresse angeben, sodass nur diese Adresse den Link einlösen kann.

Der Link ist einmalig und sieben Tage gültig. Du kannst ihn per WhatsApp oder E-Mail weitergeben; die App versendet die Einladung nicht selbst. Das Mitglied öffnet den Link, gibt seinen Benutzernamen, seine E-Mail-Adresse und sein gewünschtes Passwort ein, bestätigt die E-Mail und meldet sich an. Ein ChatGPT-Konto ist nicht erforderlich.

Unter **Mitglieder verwalten** lassen sich Nutzer sperren und wieder freigeben. Sperren entzieht den Zugriff auf neue Datenbank- und Speicheranfragen; bereits geladene Inhalte können auf dem Gerät gespeichert sein, bereits ausgestellte signierte Bild-URLs funktionieren bis zum Ablauf (15 Minuten). Das ist kein Mechanismus zum Zurückrufen bereits gesehener Fotos.

## 5. iPhone-App

In Safari die veröffentlichte URL öffnen, anmelden, Teilen → **Zum Home-Bildschirm** wählen. Das Web-App-Manifest und das App-Symbol sind enthalten. Die App benötigt Netzwerk für Anmeldung, Synchronisierung und Karte; sie ist keine native App-Store-App.

## Tests und Abnahme

```sh
node tests/check.mjs
```

Dieses Projekt wurde lokal auf JavaScript-Syntax und Datenaggregation (drei Nutzer, nur bewertete Beiträge fließen ein, persönliche Favoriten, Ersteller-Rechte) geprüft. Die Anmelde-, Registrierungs- und Admin-Ansicht (inklusive Erzeugen eines Einladungslinks) wurde in einer isolierten Browser-Vorschau mit simuliertem Backend geprüft. Das SQL wurde strukturell geprüft. Es wurde noch kein produktives Supabase-Projekt konfiguriert; der SQL-Import, Auth, SMTP, RLS und Storage müssen im eigenen Projekt vor der Nutzung abgenommen werden.

**Prüfliste nach Einrichtung:**
- Ohne Anmeldung kann niemand Restaurantdaten/Fotos abrufen.
- Registrierung ohne Einladungscode, mit abgelaufenem Code oder falscher gebundener E-Mail scheitert.
- Einen Admin und zwei Mitgliedskonten erstellen (Einladungscode jeweils nur einmal verwenden).
- Mitglied A erstellt ein Restaurant mit Foto; Mitglied B sieht es und bewertet es getrennt. Der Durchschnitt muss korrekt sein. Mitglied B darf die Restaurantstammdaten und Bewertung/Fotos von A nicht bearbeiten.
- A und B haben getrennte Favoriten; beide können nur ihre eigene Bewertung löschen.
- Ein gesperrtes Mitglied kann keine neuen Daten und Bilder abrufen bzw. schreiben. Ein widerrufener Einladungscode ist nicht mehr verwendbar.
- Nach E-Mail-Bestätigung und Passwort-Reset führen die Links zurück zur GitHub-Pages-URL.
- Safari auf dem iPhone: Standortwahl, Foto-Upload, Home-Bildschirm und erneutes Öffnen prüfen.

## Ordnerstruktur

- `docs/`: statische Website (HTML, CSS, JavaScript, Icons, Manifest).
- `supabase/setup.sql`: Datenbank, serverseitige Regeln, private Storage-Buckets und Einladungssystem.
- `supabase/first-admin.sql`: sicherer Bootstrap eines ersten Adminkontos.
- `tests/check.mjs`: lokale Tests ohne Supabase-Konto.

## Dokumentation

- [GitHub Pages – Publishing Source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- [Supabase Auth – Sign Up](https://supabase.com/docs/reference/javascript/auth-signup)
- [Supabase Auth – SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
- [Supabase Storage – Access Control](https://supabase.com/docs/guides/storage/security/access-control)
