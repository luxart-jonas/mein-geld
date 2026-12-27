-- Eigener, abgeschotteter Bereich. Er ist nicht über die Supabase-API erreichbar,
-- nur die Funktion "mein-geld" kommt heran, und die prüft vorher Login und Zulassung.
create schema if not exists mein_geld;
revoke all on schema mein_geld from public, anon, authenticated;

-- Wer die App benutzen darf. Ohne Eintrag hilft auch ein gültiges Login nichts.
create table mein_geld.zugelassen (user_id uuid primary key references auth.users on delete cascade);

-- Einmal-Codes, gespeichert nur als Prüfsumme. Ohne user_id: neues Konto. Mit user_id: neues Passwort.
create table mein_geld.einladungen (
  code_hash text primary key, gueltig_bis timestamptz not null,
  user_id uuid references auth.users on delete cascade);

create table mein_geld.kategorien (
  id integer generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  name text not null, gruppe text not null);
create unique index on mein_geld.kategorien (user_id, lower(name));

create table mein_geld.umsaetze (
  id integer generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  datum date not null, cent integer not null,
  gegenpartei text not null default '', text text not null default '', gegen_iban text not null default '',
  konto text not null default '', quelle text not null, import_id text not null,
  haendler text not null default '', schluessel text not null default '',
  kategorie_id integer references mein_geld.kategorien,
  status text not null default 'offen' check (status in ('offen','vorschlag','gelernt','bestaetigt')),
  grund text not null default '',
  unique (user_id, import_id));
create index on mein_geld.umsaetze (user_id, datum);
create index on mein_geld.umsaetze (kategorie_id);

-- cent = 0: gilt für den ganzen Händler, sonst nur für diesen Betrag
create table mein_geld.regeln (
  user_id uuid not null references auth.users on delete cascade,
  schluessel text not null, cent integer not null default 0,
  kategorie_id integer not null references mein_geld.kategorien on delete cascade,
  primary key (user_id, schluessel, cent));
create index on mein_geld.regeln (kategorie_id);

-- monate = 0: ist nichts Regelmäßiges
create table mein_geld.rhythmus (
  user_id uuid not null references auth.users on delete cascade,
  schluessel text not null, cent integer not null default 0, monate integer not null,
  primary key (user_id, schluessel, cent));

-- Der Bankschlüssel selbst liegt verschlüsselt im Supabase-Tresor (vault), hier nur der Verweis.
create table mein_geld.bankzugang (
  user_id uuid primary key references auth.users on delete cascade,
  app_id text, geheimnis_id uuid, anfrage jsonb, sitzung jsonb);

alter table mein_geld.zugelassen enable row level security;
alter table mein_geld.einladungen enable row level security;
alter table mein_geld.kategorien enable row level security;
alter table mein_geld.umsaetze enable row level security;
alter table mein_geld.regeln enable row level security;
alter table mein_geld.rhythmus enable row level security;
alter table mein_geld.bankzugang enable row level security;
revoke all on all tables in schema mein_geld from public, anon, authenticated;

-- Wird ein Konto gelöscht, verschwindet auch der Bankschlüssel aus dem Tresor
create function mein_geld.geheimnis_loeschen() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.geheimnis_id;
  return old;
end $$;
revoke all on function mein_geld.geheimnis_loeschen() from public, anon, authenticated;
create trigger geheimnis_loeschen after delete on mein_geld.bankzugang
  for each row execute function mein_geld.geheimnis_loeschen();
