// Away from every other script's ports (docs/testing.md); a second checkout can move them.
export const APP_PORT = Number(process.env.E2E_APP_PORT) || 3300;
export const DB_PORT = Number(process.env.E2E_DB_PORT) || 5440;
/** The one address the app is opened at: signatures and links are bound to it. */
export const APP_URL = `http://localhost:${APP_PORT}`;
