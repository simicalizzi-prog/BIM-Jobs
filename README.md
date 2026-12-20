# BIM Remote Jobs · v0.1

Webapp personale (PWA su GitHub Pages) per offerte **BIM modeller 100% remote**, Italia ed estero.

## Architettura
| Parte | Dove gira | Cosa fa |
|---|---|---|
| `index.html`, `app.js`, `style.css` | GitHub Pages (iPhone/PC) | Login Google, elenco + mappa, match col CV, raccomandati |
| `scripts/fetch_jobs.py` | GitHub Actions, ogni 3 ore | Legge le API, filtra BIM + remoto da Italia, geolocalizza, scrive `data/jobs.json`, invia le push |
| `skills.json` | entrambi | Dizionario competenze e pesi del match |
| `sources.json` | entrambi | Fonti ammesse con TrustScore Trustpilot e soglia minima |

Il CV **non** va nel repository (su GitHub Pages gratuito il repo è pubblico): resta nella memoria del browser di ogni dispositivo.
Al job delle notifiche arriva solo l'elenco delle competenze (secret `CV_KEYWORDS`).

## Installazione
1. **Repository** – nuovo repo (es. `BIM-Jobs`), caricare tutti i file, Settings → Pages → Deploy from branch `main` / root.
2. **Login Google** – nel progetto Google Cloud già usato per l'Agenda: Credenziali → client OAuth "Applicazione web" →
   aggiungere `https://<utente>.github.io` alle *Origini JavaScript autorizzate*. Copiare il Client ID in `config.js`
   (`GOOGLE_CLIENT_ID`) e la propria Gmail in `ALLOWED_EMAILS`.
3. **Fonti** – Settings → Secrets and variables → Actions:
   - `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` (registrazione gratuita su developer.adzuna.com — è la fonte principale per l'Italia).
   - Avvio: Actions → *Aggiorna offerte* → Run workflow. Sostituisce i dati dimostrativi.
4. **Notifiche push**
   - Generare le chiavi: `npx web-push generate-vapid-keys`.
   - Public key → `config.js` (`VAPID_PUBLIC_KEY`); Private key → secret `VAPID_PRIVATE_KEY`; secret `VAPID_SUBJECT` = `mailto:<tua gmail>`.
   - iPhone: Safari → Condividi → *Aggiungi alla schermata Home*, aprire l'app da lì → Notifiche → Attiva → Copia iscrizione → secret `PUSH_SUBSCRIPTION`.
5. **CV** – nell'app: CV → carica PDF/DOCX/TXT → Copia chiave → secret `CV_KEYWORDS`. Ripetere quando il CV cambia.

## Match
`match = 70% × copertura pesata delle competenze richieste dall'annuncio presenti nel CV + 30% × pertinenza del ruolo`.
La copertura è ridotta per annunci con poche competenze dichiarate. Stessa formula in `app.js` e `fetch_jobs.py`.

## Limiti noti
- **LinkedIn, Indeed, Upwork**: nessuna API pubblica; lo scraping viola i termini d'uso. Sono raggiungibili da *Altri siti* con la ricerca già filtrata.
- **Fiverr**: è un marketplace dove si vendono servizi, non contiene offerte di lavoro da cercare.
- **Trustpilot**: nessuna API gratuita. I punteggi in `sources.json` sono letti a mano il 20/12/2026; `null` = profilo non trovato.
- Le bacheche remote (Himalayas, Jobicy, Remotive, Remote OK…) sono orientate all'IT: le offerte BIM sono poche.
- Offerte "Worldwide" senza località non compaiono in mappa (solo in elenco).
- Il login Google su sito statico protegge l'interfaccia, non `data/jobs.json` (che è comunque pubblico e non contiene dati personali).
