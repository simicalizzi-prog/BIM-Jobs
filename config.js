// Configurazione personale — l'unico file da modificare a mano.
window.CFG = {
  // Client ID OAuth "Applicazione web" (può essere lo stesso progetto Google Cloud dell'Agenda:
  // aggiungere https://<utente>.github.io tra le "Origini JavaScript autorizzate").
  // Vuoto = modalità sviluppo, login saltato.
  GOOGLE_CLIENT_ID: "519367291488-74av9kvqp1jkr2j2f175urcdbbaf0rup.apps.googleusercontent.com",

  // Account ammessi. Vuoto = qualsiasi account Google.
  ALLOWED_EMAILS: ["si.micalizzi@gmail.com"],

  // Chiave pubblica VAPID per le notifiche push (vedi README, passo 4).
  VAPID_PUBLIC_KEY: "",

  // Soglia per "Raccomandati" e per le notifiche push.
  MATCH_MIN: 60,

  // Scala colori dell'icona: rosso = match basso → verde = match alto.
  // false = scala opposta (verde = basso, rosso = alto).
  INVERT_COLORS: true
};
