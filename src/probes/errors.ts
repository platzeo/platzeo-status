/** Turns a socket or TLS error into a sentence a restaurant owner can read. */
export function describeError(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { code?: string };
  const code = e?.code ?? "";
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "Der Name lässt sich nicht auflösen (DNS).";
    case "ECONNREFUSED":
      return "Der Server lehnt die Verbindung ab.";
    case "ECONNRESET":
    case "EPIPE":
      return "Der Server hat die Verbindung abgebrochen.";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "Der Server ist im Netz nicht erreichbar.";
    case "ETIMEDOUT":
    case "TIMEOUT":
      return "Keine Antwort innerhalb der Wartezeit.";
    case "CERT_HAS_EXPIRED":
      return "Das TLS-Zertifikat ist abgelaufen.";
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return "Das TLS-Zertifikat gilt nicht für diesen Namen.";
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      return "Dem TLS-Zertifikat wird nicht vertraut.";
  }
  return e?.message ? `Fehler: ${e.message}` : "Unbekannter Fehler.";
}

export class TimeoutError extends Error {
  code = "TIMEOUT";
  constructor(ms: number) {
    super(`no answer within ${ms} ms`);
  }
}
