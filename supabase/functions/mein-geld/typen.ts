/** Meldung, die so in der App angezeigt werden darf. */
export class Fehler extends Error {
  status: number;
  constructor(text: string, status = 400) { super(text); this.status = status; }
}
export type Buchung = { datum: string; cent: number; gegenpartei: string; text: string; gegen_iban: string; konto: string; quelle: string };
export type Db = {
  // deno-lint-ignore no-explicit-any
  query(sql: string, werte?: unknown[]): Promise<any[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
};
