-- Pocky · Phase 9A · Personal expense management
--
-- Personal expenses (Phase 5B) become a full record of what you spend on your own, kept apart from
-- your groups.
--
--   Fields. As well as its title, amount, date, category and note, each one now has a merchant
--   (where you paid; optional), a payment method (UPI, cash, a debit or credit card, net banking,
--   a wallet, or another way) and, optionally, a receipt: one of your scanned receipts (Phase 7A).
--
--   Categories (public.personal_categories). Eleven are built in: Food, Groceries, Travel,
--   Shopping, Entertainment, Education, Healthcare, Bills, Rent, Subscriptions and Other. You can
--   add your own, which only you can see, and rename or delete them. Deleting one keeps it on the
--   expenses that have it (their history doesn't change), but it can't be picked again; adding one
--   with the same name brings it back. Personal expenses saved before this phase in 'fun' are now
--   Entertainment, and those in 'stay' Travel. Group expenses keep their own categories.
--
--   Merchant rules: how a category is suggested from where you paid, in this order:
--     1. your rules (public.personal_merchant_rules), e.g. "Starbucks → Entertainment";
--     2. global rules (public.merchant_category_rules, kind 'merchant'), e.g. "Swiggy → Food";
--     3. as a fallback, a suggestion from the words in the merchant's name and the title (kind
--        'keyword': "pharmacy" → Healthcare, "rent" → Rent); failing that, Other.
--   A rule matches when its words appear, whole and in order, in the merchant's name (or the title,
--   when there is no merchant); the longest match wins. Names are compared in the form
--   private.merchant_key() gives them: lower case, punctuation dropped, "Pvt Ltd" and the like
--   left off. When you save an expense with a merchant, in a category other than the one suggested
--   for it, that is a correction: it is saved as your rule for that merchant ('learned'), so it is
--   suggested next time. You can also add, change and delete rules yourself ('manual').
--
--   Versions (public.personal_expense_versions). Every change to a personal expense is a new
--   version, a snapshot of the whole expense; nothing about an earlier version is ever changed. An
--   edit names the version it was made from, and is refused if the expense changed since (PKY31).
--   Version 1 of an expense saved before this phase is 'legacy': as it stood then. Checked at
--   commit whoever writes (PKY33): an expense is always exactly its latest version. The books work
--   as before: an edit that changes the amount or date reverses its entry and posts it again;
--   deleting reverses it.
--
--   Receipts. receipts.personal_expense_id: the personal expense a receipt is attached to. A
--   receipt is used once, either split into a group expense (Phase 7B) or attached to one personal
--   expense, never both, so the same bill can't count twice in what you spent (PKY28, whoever
--   writes). Deleting a personal expense frees its receipt; deleting a receipt keeps the expense.
--
-- Personal and group money stay apart: a personal expense is posted only to your own books
-- (Phase 5B), which have no group, member or group account in them, so nothing here can reach a
-- group's books or anyone's balance.
--
-- Functions (signed in): save_personal_expense (new arguments: base version, merchant, payment
-- method, receipt; returns the id, the version and any rule it learned), delete_personal_expense,
-- suggest_personal_category, save_personal_category, delete_personal_category,
-- save_merchant_rule, delete_merchant_rule. get_personal_ledger also returns the new fields, each
-- expense's receipt, and your categories.
--
-- Error codes used: 42501 not yours · 22023 a value isn't valid · PKY18 deleted · PKY28 the receipt
-- can't be used for it · PKY31 changed since it was opened · PKY33 an expense changes only through
-- a new version.

-- ---------------------------------------------------------------------------------------------
-- Names, as rules compare them
-- ---------------------------------------------------------------------------------------------

-- A merchant's name (or a title) as rules compare it: lower case, apostrophes dropped, anything
-- else that isn't a letter or digit a space, and a company suffix left off. "Domino's Pizza" →
-- 'dominos pizza', "Swiggy Pvt. Ltd." → 'swiggy', "H&M" → 'h m'. Null when nothing is left.
create or replace function private.merchant_key(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    regexp_replace(
      btrim(regexp_replace(regexp_replace(lower(coalesce(p_text, '')), '[''’`]', '', 'g'), '[^[:alnum:]]+', ' ', 'g')),
      '( (pvt|private))? (ltd|limited)$| (llp|inc)$', ''),
    '');
$$;

revoke all on function private.merchant_key(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Categories
-- ---------------------------------------------------------------------------------------------
create table public.personal_categories (
  -- A built-in category's key ('food'), or a uuid for someone's own.
  id text primary key,
  -- Whose it is: null for the built-in ones, which everyone has.
  user_id uuid references public.profiles (id) on delete cascade,
  name text not null,
  emoji text not null,
  -- The built-in ones' order (people's own follow, by name).
  position smallint,
  -- When its owner deleted it: kept for the expenses that have it, but it can't be picked again.
  archived_at timestamptz,
  created_at timestamptz not null default now(),

  constraint personal_categories_kind check (
    case
      when user_id is null then id ~ '^[a-z]{2,20}$' and position is not null and archived_at is null
      else id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and position is null
    end
  ),
  constraint personal_categories_name_valid check (
    name = btrim(regexp_replace(name, '\s+', ' ', 'g')) and char_length(name) between 1 and 30 and name !~ '[[:cntrl:]]'
  ),
  constraint personal_categories_emoji_valid check (char_length(emoji) between 1 and 16 and emoji !~ '[[:space:][:cntrl:]]')
);

comment on table public.personal_categories is
  'Categories for personal expenses: the built-in ones (no owner) and each person''s own (readable by their owner only). Written through save_personal_category().';

-- One live category of a name for each person, and none named like a built-in one (below).
create unique index personal_categories_name_unique
  on public.personal_categories (coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where archived_at is null;
create index personal_categories_by_user on public.personal_categories (user_id) where user_id is not null;

insert into public.personal_categories (id, name, emoji, position) values
  ('food', 'Food', '🍜', 1),
  ('groceries', 'Groceries', '🛒', 2),
  ('travel', 'Travel', '🛺', 3),
  ('shopping', 'Shopping', '🛍️', 4),
  ('entertainment', 'Entertainment', '🎬', 5),
  ('education', 'Education', '🎓', 6),
  ('healthcare', 'Healthcare', '🩺', 7),
  ('bills', 'Bills', '💡', 8),
  ('rent', 'Rent', '🔑', 9),
  ('subscriptions', 'Subscriptions', '🔁', 10),
  ('other', 'Other', '🪙', 11);

create or replace function private.personal_categories_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.id <> old.id or new.user_id is distinct from old.user_id) then
    raise exception 'A category can''t change hands.' using errcode = '22023';
  end if;
  if new.user_id is not null and new.archived_at is null
     and exists (select 1 from public.personal_categories c where c.user_id is null and lower(c.name) = lower(new.name)) then
    raise exception '“%” is already a category.', new.name using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger personal_categories_check
  before insert or update on public.personal_categories
  for each row execute function private.personal_categories_check();

-- Whether someone can file something under a category now: a built-in one, or one of their own
-- they haven't deleted.
create or replace function private.category_usable(p_user uuid, p_category text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.personal_categories c
     where c.id = p_category
       and (c.user_id is null or (c.user_id = p_user and c.archived_at is null))
  );
$$;

-- For expenses and rules: something keeps a category its owner later deleted, but can't be given
-- one (or someone else's).
create or replace function private.personal_category_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' or new.category is distinct from old.category)
     and not private.category_usable(new.user_id, new.category) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function private.personal_categories_check() from public, anon, authenticated;
revoke all on function private.category_usable(uuid, text) from public, anon, authenticated;
revoke all on function private.personal_category_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Personal expenses: the new categories, merchant, payment method and version
-- ---------------------------------------------------------------------------------------------
alter table public.personal_expenses drop constraint personal_expenses_category_valid;

-- 'fun' and 'stay' aren't personal categories any more. Nobody changed these expenses, so their
-- updated_at is kept (the ledger's own check runs here, and finds nothing to post).
alter table public.personal_expenses disable trigger personal_expenses_before_update;
update public.personal_expenses
   set category = case category when 'fun' then 'entertainment' else 'travel' end
 where category in ('fun', 'stay');
set constraints all immediate;
alter table public.personal_expenses enable trigger personal_expenses_before_update;

alter table public.personal_expenses
  add column merchant text,
  -- How it was paid; null only on an expense saved before this phase that hasn't been edited.
  add column payment_method text,
  -- Its latest version (public.personal_expense_versions).
  add column version integer not null default 1,
  add constraint personal_expenses_category foreign key (category) references public.personal_categories (id),
  add constraint personal_expenses_merchant_valid check (
    merchant is null
    or (merchant = btrim(regexp_replace(merchant, '\s+', ' ', 'g')) and char_length(merchant) between 1 and 80 and merchant !~ '[[:cntrl:]]')
  ),
  add constraint personal_expenses_payment_method_valid check (
    payment_method is null or payment_method in ('upi', 'cash', 'debit_card', 'credit_card', 'net_banking', 'wallet', 'other')
  ),
  add constraint personal_expenses_version_valid check (version >= 1);

comment on column public.personal_expenses.category is 'A personal category (public.personal_categories): built in, or its owner''s own.';
comment on column public.personal_expenses.merchant is 'Where it was paid, as its owner wrote it.';
comment on column public.personal_expenses.payment_method is
  'upi · cash · debit_card · credit_card · net_banking · wallet · other. Null only on an expense from before Phase 9A that hasn''t been edited since.';
comment on column public.personal_expenses.version is 'Its latest version: the expense is always exactly that version.';

create index personal_expenses_by_category on public.personal_expenses (category);

create trigger personal_expenses_category_check
  before insert or update of category on public.personal_expenses
  for each row execute function private.personal_category_check();

grant select (merchant, payment_method, version) on table public.personal_expenses to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Versions
-- ---------------------------------------------------------------------------------------------
create table public.personal_expense_versions (
  expense_id uuid not null,
  user_id uuid not null,
  version integer not null,
  -- created: added · edited: changed by its owner · deleted: deleted by its owner ·
  -- legacy: as it stood when versions began (Phase 9A)
  change text not null,
  -- The whole expense, as it was in this version.
  title text not null,
  description text,
  category text not null references public.personal_categories (id),
  merchant text,
  payment_method text,
  amount_paise bigint not null,
  expense_date date not null,
  status text not null,
  created_at timestamptz not null default now(),

  primary key (expense_id, version),
  constraint personal_expense_versions_expense foreign key (expense_id, user_id)
    references public.personal_expenses (id, user_id) on delete cascade,
  constraint personal_expense_versions_version_valid check (version >= 1),
  constraint personal_expense_versions_change_valid check (change in ('created', 'edited', 'deleted', 'legacy')),
  constraint personal_expense_versions_first check ((version = 1) = (change in ('created', 'legacy'))),
  constraint personal_expense_versions_status_valid check (
    status in ('recorded', 'deleted') and (change <> 'deleted' or status = 'deleted') and (change not in ('created', 'edited') or status = 'recorded')
  )
);

comment on table public.personal_expense_versions is
  'Every version of a personal expense: a snapshot of the whole expense. Append-only; readable by its owner only.';

create index personal_expense_versions_by_user on public.personal_expense_versions (user_id);

-- Every expense saved so far is its version 1, as it stands.
insert into public.personal_expense_versions
  (expense_id, user_id, version, change, title, description, category, merchant, payment_method, amount_paise, expense_date, status, created_at)
select e.id, e.user_id, 1, 'legacy', e.title, e.description, e.category, null, null, e.amount_paise, e.expense_date, e.status, e.updated_at
  from public.personal_expenses e;

-- Versions are kept for good (they go only with their owner's account).
create trigger personal_expense_versions_append_only
  before update or delete on public.personal_expense_versions
  for each row execute function private.personal_ledger_append_only();

-- Raises PKY33 unless an expense has versions 1 to its version, the latest being exactly the
-- expense as it stands.
create or replace function private.assert_personal_expense_versioned(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.personal_expenses;
  v_latest public.personal_expense_versions;
  v_count integer;
begin
  select * into v_expense from public.personal_expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;
  select count(*) into v_count
    from public.personal_expense_versions v
   where v.expense_id = p_expense_id and v.version between 1 and v_expense.version;
  select * into v_latest
    from public.personal_expense_versions v
   where v.expense_id = p_expense_id
   order by v.version desc
   limit 1;
  if v_count <> v_expense.version
     or v_latest.version is distinct from v_expense.version
     or (v_latest.title, v_latest.description, v_latest.category, v_latest.merchant, v_latest.payment_method,
         v_latest.amount_paise, v_latest.expense_date, v_latest.status)
        is distinct from
        (v_expense.title, v_expense.description, v_expense.category, v_expense.merchant, v_expense.payment_method,
         v_expense.amount_paise, v_expense.expense_date, v_expense.status) then
    raise exception '“%” changes only through a new version.', v_expense.title using errcode = 'PKY33';
  end if;
end;
$$;

create or replace function private.personal_expense_versions_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_personal_expense_versioned(
    (to_jsonb(new) ->> case when tg_table_name = 'personal_expenses' then 'id' else 'expense_id' end)::uuid);
  return null;
end;
$$;

create constraint trigger personal_expenses_versioned
  after insert or update on public.personal_expenses
  deferrable initially deferred
  for each row execute function private.personal_expense_versions_check();
create constraint trigger personal_expense_versions_consistent
  after insert on public.personal_expense_versions
  deferrable initially deferred
  for each row execute function private.personal_expense_versions_check();

revoke all on function private.assert_personal_expense_versioned(uuid) from public, anon, authenticated;
revoke all on function private.personal_expense_versions_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Receipts: attached to a personal expense, or split in a group, never both
-- ---------------------------------------------------------------------------------------------
alter table public.receipts
  add column personal_expense_id uuid,
  add constraint receipts_personal_expense foreign key (personal_expense_id, user_id)
    references public.personal_expenses (id, user_id) on delete set null (personal_expense_id),
  add constraint receipts_personal_expense_unique unique (personal_expense_id),
  add constraint receipts_one_use check (expense_id is null or personal_expense_id is null);

comment on column public.receipts.personal_expense_id is
  'The personal expense it is attached to (only its owner sees it). A receipt split into a group expense can''t be attached, and the other way round.';

create or replace function private.receipts_one_use()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.expense_id is not null and new.personal_expense_id is not null then
    if tg_op = 'UPDATE' and old.personal_expense_id is not null and new.expense_id is distinct from old.expense_id then
      raise exception 'This receipt is attached to a personal expense, so it can''t be split in a group too.' using errcode = 'PKY28';
    end if;
    raise exception 'This receipt has been split into a group expense, so it can''t be a personal expense too.' using errcode = 'PKY28';
  end if;
  return new;
end;
$$;

create trigger receipts_one_use
  before insert or update of expense_id, personal_expense_id on public.receipts
  for each row execute function private.receipts_one_use();

revoke all on function private.receipts_one_use() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Merchant rules
-- ---------------------------------------------------------------------------------------------
create table public.merchant_category_rules (
  id bigint generated always as identity primary key,
  -- merchant: a merchant's name ('swiggy') · keyword: a word that suggests a category ('pharmacy'),
  -- looked for in the merchant's name and the title when no merchant rule matches
  kind text not null,
  -- Words, as private.merchant_key() gives them.
  pattern text not null,
  category text not null references public.personal_categories (id),

  constraint merchant_category_rules_kind_valid check (kind in ('merchant', 'keyword')),
  constraint merchant_category_rules_pattern_unique unique (kind, pattern),
  constraint merchant_category_rules_pattern_valid check (pattern = private.merchant_key(pattern) and char_length(pattern) <= 60),
  constraint merchant_category_rules_built_in check (category ~ '^[a-z]+$')
);

comment on table public.merchant_category_rules is
  'Rules everyone shares for suggesting a personal expense''s category: merchants, then keywords as the fallback. Read-only to people.';

create table public.personal_merchant_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- The merchant as written when the rule was made, and as rules compare it.
  merchant text not null,
  merchant_key text not null,
  category text not null references public.personal_categories (id),
  -- learned: from correcting a suggested category · manual: added or changed by its owner
  origin text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint personal_merchant_rules_merchant_unique unique (user_id, merchant_key),
  constraint personal_merchant_rules_merchant_valid check (
    merchant = btrim(regexp_replace(merchant, '\s+', ' ', 'g')) and char_length(merchant) between 1 and 80 and merchant !~ '[[:cntrl:]]'
  ),
  constraint personal_merchant_rules_key_valid check (merchant_key = private.merchant_key(merchant)),
  constraint personal_merchant_rules_origin_valid check (origin in ('learned', 'manual'))
);

comment on table public.personal_merchant_rules is
  'A person''s own merchant → category rules, used before the global ones. Readable by their owner only; written by save_personal_expense() (learned) and save_merchant_rule().';

create index personal_merchant_rules_by_category on public.personal_merchant_rules (category);

create trigger personal_merchant_rules_category_check
  before insert or update of category on public.personal_merchant_rules
  for each row execute function private.personal_category_check();

-- The global rules: well-known merchants, then words.
insert into public.merchant_category_rules (kind, pattern, category)
select 'merchant', private.merchant_key(name), category
  from (values
    -- Food
    ('Swiggy', 'food'), ('Zomato', 'food'), ('Domino''s', 'food'), ('McDonald''s', 'food'), ('KFC', 'food'),
    ('Burger King', 'food'), ('Pizza Hut', 'food'), ('Subway', 'food'), ('Starbucks', 'food'),
    ('Cafe Coffee Day', 'food'), ('Chaayos', 'food'), ('Haldiram''s', 'food'), ('Barbeque Nation', 'food'),
    ('Behrouz Biryani', 'food'), ('Faasos', 'food'), ('EatSure', 'food'), ('Box8', 'food'), ('Wow! Momo', 'food'),
    ('Theobroma', 'food'), ('Third Wave Coffee', 'food'), ('Blue Tokai', 'food'), ('Dunkin', 'food'),
    ('Baskin Robbins', 'food'), ('Naturals Ice Cream', 'food'),
    -- Groceries
    ('BigBasket', 'groceries'), ('Blinkit', 'groceries'), ('Zepto', 'groceries'), ('Swiggy Instamart', 'groceries'),
    ('Instamart', 'groceries'), ('DMart', 'groceries'), ('D Mart', 'groceries'), ('JioMart', 'groceries'),
    ('More Supermarket', 'groceries'), ('Reliance Fresh', 'groceries'), ('Reliance Smart', 'groceries'),
    ('Spencer''s', 'groceries'), ('Nature''s Basket', 'groceries'), ('Star Bazaar', 'groceries'),
    ('Ratnadeep', 'groceries'), ('Amazon Fresh', 'groceries'), ('Country Delight', 'groceries'),
    ('Milkbasket', 'groceries'), ('Licious', 'groceries'), ('FreshToHome', 'groceries'),
    -- Travel
    ('Uber', 'travel'), ('Ola', 'travel'), ('Rapido', 'travel'), ('IRCTC', 'travel'), ('redBus', 'travel'),
    ('MakeMyTrip', 'travel'), ('Goibibo', 'travel'), ('Cleartrip', 'travel'), ('Yatra', 'travel'), ('ixigo', 'travel'),
    ('IndiGo', 'travel'), ('Air India', 'travel'), ('Akasa Air', 'travel'), ('SpiceJet', 'travel'), ('Vistara', 'travel'),
    ('Namma Metro', 'travel'), ('Delhi Metro', 'travel'), ('BMTC', 'travel'), ('Indian Oil', 'travel'),
    ('IOCL', 'travel'), ('Bharat Petroleum', 'travel'), ('BPCL', 'travel'), ('HPCL', 'travel'), ('Shell', 'travel'),
    ('FASTag', 'travel'), ('OYO', 'travel'), ('Airbnb', 'travel'), ('Booking.com', 'travel'), ('Agoda', 'travel'),
    ('Zoomcar', 'travel'), ('Yulu', 'travel'),
    -- Shopping
    ('Amazon', 'shopping'), ('Flipkart', 'shopping'), ('Myntra', 'shopping'), ('AJIO', 'shopping'), ('Meesho', 'shopping'),
    ('Nykaa', 'shopping'), ('Tata CLiQ', 'shopping'), ('Croma', 'shopping'), ('Reliance Digital', 'shopping'),
    ('Decathlon', 'shopping'), ('IKEA', 'shopping'), ('Lifestyle', 'shopping'), ('Pantaloons', 'shopping'),
    ('Westside', 'shopping'), ('Max Fashion', 'shopping'), ('H&M', 'shopping'), ('Zara', 'shopping'),
    ('Uniqlo', 'shopping'), ('Lenskart', 'shopping'), ('FirstCry', 'shopping'), ('Pepperfry', 'shopping'),
    ('Urban Ladder', 'shopping'),
    -- Entertainment
    ('BookMyShow', 'entertainment'), ('PVR', 'entertainment'), ('INOX', 'entertainment'), ('Cinepolis', 'entertainment'),
    ('Steam', 'entertainment'), ('PlayStation', 'entertainment'), ('Xbox', 'entertainment'), ('Timezone', 'entertainment'),
    ('Wonderla', 'entertainment'), ('Imagicaa', 'entertainment'),
    -- Education
    ('Udemy', 'education'), ('Coursera', 'education'), ('BYJU''S', 'education'), ('Unacademy', 'education'),
    ('Vedantu', 'education'), ('Physics Wallah', 'education'), ('upGrad', 'education'), ('Simplilearn', 'education'),
    ('Great Learning', 'education'), ('Sapna Book House', 'education'),
    -- Healthcare
    ('Apollo Pharmacy', 'healthcare'), ('Apollo Hospitals', 'healthcare'), ('PharmEasy', 'healthcare'), ('1mg', 'healthcare'),
    ('Netmeds', 'healthcare'), ('MedPlus', 'healthcare'), ('Practo', 'healthcare'), ('Manipal Hospitals', 'healthcare'),
    ('Fortis', 'healthcare'), ('Narayana Health', 'healthcare'), ('Dr Lal PathLabs', 'healthcare'),
    ('Thyrocare', 'healthcare'), ('Healthians', 'healthcare'), ('Wellness Forever', 'healthcare'),
    -- Bills
    ('Airtel', 'bills'), ('Jio', 'bills'), ('Vodafone Idea', 'bills'), ('BSNL', 'bills'), ('ACT Fibernet', 'bills'),
    ('Hathway', 'bills'), ('Tata Play', 'bills'), ('Dish TV', 'bills'), ('BESCOM', 'bills'), ('Tata Power', 'bills'),
    ('Adani Electricity', 'bills'), ('MSEDCL', 'bills'), ('TNEB', 'bills'), ('BSES', 'bills'), ('Mahanagar Gas', 'bills'),
    ('Indane', 'bills'), ('Bharat Gas', 'bills'), ('HP Gas', 'bills'), ('LIC', 'bills'), ('Policybazaar', 'bills'),
    ('ACKO', 'bills'),
    -- Rent
    ('NoBroker', 'rent'), ('Nestaway', 'rent'), ('Stanza Living', 'rent'), ('Zolo', 'rent'),
    -- Subscriptions
    ('Netflix', 'subscriptions'), ('Spotify', 'subscriptions'), ('Amazon Prime', 'subscriptions'),
    ('Prime Video', 'subscriptions'), ('Disney+ Hotstar', 'subscriptions'), ('Hotstar', 'subscriptions'),
    ('JioCinema', 'subscriptions'), ('JioHotstar', 'subscriptions'), ('SonyLIV', 'subscriptions'), ('ZEE5', 'subscriptions'),
    ('YouTube Premium', 'subscriptions'), ('Apple Music', 'subscriptions'), ('iCloud', 'subscriptions'),
    ('Google One', 'subscriptions'), ('Microsoft 365', 'subscriptions'), ('Adobe', 'subscriptions'),
    ('LinkedIn Premium', 'subscriptions'), ('Gaana', 'subscriptions'), ('Audible', 'subscriptions'),
    ('Canva', 'subscriptions'), ('cult.fit', 'subscriptions')
  ) as r(name, category);

insert into public.merchant_category_rules (kind, pattern, category)
select 'keyword', private.merchant_key(word), category
  from (values
    ('restaurant', 'food'), ('cafe', 'food'), ('coffee', 'food'), ('bakery', 'food'), ('biryani', 'food'), ('pizza', 'food'),
    ('burger', 'food'), ('dhaba', 'food'), ('canteen', 'food'), ('mess', 'food'), ('tea', 'food'), ('chai', 'food'),
    ('juice', 'food'), ('sweets', 'food'), ('snacks', 'food'), ('lunch', 'food'), ('dinner', 'food'), ('breakfast', 'food'),
    ('food', 'food'), ('meal', 'food'), ('tiffin', 'food'), ('dosa', 'food'), ('momos', 'food'), ('ice cream', 'food'),
    ('grocery', 'groceries'), ('groceries', 'groceries'), ('supermarket', 'groceries'), ('kirana', 'groceries'),
    ('vegetables', 'groceries'), ('veggies', 'groceries'), ('fruits', 'groceries'), ('milk', 'groceries'),
    ('dairy', 'groceries'), ('provisions', 'groceries'), ('mart', 'groceries'), ('ration', 'groceries'), ('eggs', 'groceries'),
    ('cab', 'travel'), ('taxi', 'travel'), ('auto', 'travel'), ('rickshaw', 'travel'), ('metro', 'travel'), ('bus', 'travel'),
    ('train', 'travel'), ('railway', 'travel'), ('flight', 'travel'), ('airline', 'travel'), ('airport', 'travel'),
    ('fuel', 'travel'), ('petrol', 'travel'), ('diesel', 'travel'), ('toll', 'travel'), ('parking', 'travel'),
    ('travel', 'travel'), ('trip', 'travel'), ('visa', 'travel'),
    ('clothes', 'shopping'), ('clothing', 'shopping'), ('shoes', 'shopping'), ('fashion', 'shopping'),
    ('electronics', 'shopping'), ('gadget', 'shopping'), ('mall', 'shopping'), ('gift', 'shopping'), ('apparel', 'shopping'),
    ('footwear', 'shopping'), ('furniture', 'shopping'), ('shopping', 'shopping'),
    ('movie', 'entertainment'), ('movies', 'entertainment'), ('cinema', 'entertainment'), ('concert', 'entertainment'),
    ('gaming', 'entertainment'), ('game', 'entertainment'), ('games', 'entertainment'), ('theatre', 'entertainment'),
    ('party', 'entertainment'), ('bowling', 'entertainment'), ('amusement', 'entertainment'), ('museum', 'entertainment'),
    ('zoo', 'entertainment'),
    ('school', 'education'), ('college', 'education'), ('tuition', 'education'), ('course', 'education'),
    ('class', 'education'), ('classes', 'education'), ('book', 'education'), ('books', 'education'), ('exam', 'education'),
    ('university', 'education'), ('coaching', 'education'), ('stationery', 'education'), ('workshop', 'education'),
    ('textbook', 'education'), ('library', 'education'),
    ('pharmacy', 'healthcare'), ('medical', 'healthcare'), ('medicine', 'healthcare'), ('medicines', 'healthcare'),
    ('chemist', 'healthcare'), ('hospital', 'healthcare'), ('clinic', 'healthcare'), ('doctor', 'healthcare'),
    ('dentist', 'healthcare'), ('dental', 'healthcare'), ('diagnostics', 'healthcare'), ('lab', 'healthcare'),
    ('health', 'healthcare'), ('checkup', 'healthcare'), ('physio', 'healthcare'), ('optician', 'healthcare'),
    ('electricity', 'bills'), ('water bill', 'bills'), ('gas', 'bills'), ('recharge', 'bills'), ('broadband', 'bills'),
    ('internet', 'bills'), ('wifi', 'bills'), ('postpaid', 'bills'), ('prepaid', 'bills'), ('bill', 'bills'),
    ('insurance', 'bills'), ('maintenance', 'bills'), ('dth', 'bills'),
    ('rent', 'rent'), ('pg', 'rent'), ('landlord', 'rent'), ('lease', 'rent'), ('hostel', 'rent'),
    ('subscription', 'subscriptions'), ('membership', 'subscriptions'), ('premium', 'subscriptions'),
    ('renewal', 'subscriptions'), ('gym', 'subscriptions')
  ) as r(word, category);

-- The category suggested for an expense: { category, source, pattern }. source: 'yours' (one of
-- your rules; pattern is its merchant as written) · 'global' (a global merchant rule) · 'keyword'
-- (a word in the merchant's name or the title) · 'none' (nothing matched: Other).
create or replace function private.suggest_category(p_user uuid, p_merchant text, p_title text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_name text := coalesce(private.merchant_key(p_merchant), private.merchant_key(p_title));
  v_words text := private.merchant_key(concat_ws(' ', p_merchant, p_title));
  v_category text;
  v_pattern text;
begin
  if v_name is not null then
    select r.category, r.merchant into v_category, v_pattern
      from public.personal_merchant_rules r
     where r.user_id = p_user
       and ' ' || v_name || ' ' like '% ' || r.merchant_key || ' %'
       and private.category_usable(p_user, r.category)
     order by char_length(r.merchant_key) desc, r.updated_at desc
     limit 1;
    if v_category is not null then
      return jsonb_build_object('category', v_category, 'source', 'yours', 'pattern', v_pattern);
    end if;
    select g.category, g.pattern into v_category, v_pattern
      from public.merchant_category_rules g
     where g.kind = 'merchant' and ' ' || v_name || ' ' like '% ' || g.pattern || ' %'
     order by char_length(g.pattern) desc, g.id
     limit 1;
    if v_category is not null then
      return jsonb_build_object('category', v_category, 'source', 'global', 'pattern', v_pattern);
    end if;
  end if;
  if v_words is not null then
    select g.category, g.pattern into v_category, v_pattern
      from public.merchant_category_rules g
      join public.personal_categories c on c.id = g.category
     where g.kind = 'keyword' and ' ' || v_words || ' ' like '% ' || g.pattern || ' %'
     order by char_length(g.pattern) desc, c.position, g.id
     limit 1;
    if v_category is not null then
      return jsonb_build_object('category', v_category, 'source', 'keyword', 'pattern', v_pattern);
    end if;
  end if;
  return jsonb_build_object('category', 'other', 'source', 'none', 'pattern', null);
end;
$$;

revoke all on function private.suggest_category(uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security
-- ---------------------------------------------------------------------------------------------
revoke all on table public.personal_categories, public.personal_expense_versions,
  public.merchant_category_rules, public.personal_merchant_rules from anon, authenticated;

grant select on table public.personal_categories, public.personal_expense_versions, public.merchant_category_rules,
  public.personal_merchant_rules to authenticated;

alter table public.personal_categories enable row level security;
alter table public.personal_expense_versions enable row level security;
alter table public.merchant_category_rules enable row level security;
alter table public.personal_merchant_rules enable row level security;

create policy "People can read the built-in categories and their own"
  on public.personal_categories for select to authenticated
  using (user_id is null or user_id = (select auth.uid()));
create policy "People can read their own expenses' versions"
  on public.personal_expense_versions for select to authenticated
  using (user_id = (select auth.uid()));
create policy "Signed-in people can read the global merchant rules"
  on public.merchant_category_rules for select to authenticated
  using (true);
create policy "People can read their own merchant rules"
  on public.personal_merchant_rules for select to authenticated
  using (user_id = (select auth.uid()));

-- No INSERT, UPDATE or DELETE policies: everything is written by the functions below.

-- ---------------------------------------------------------------------------------------------
-- API: personal expenses
--
-- Error codes: 42501 not signed in, or not yours · 22023 a value is invalid (the message says
-- which) · PKY18 the expense was deleted · PKY28 the receipt can't be attached · PKY31 the
-- expense changed since it was opened.
-- ---------------------------------------------------------------------------------------------
drop function public.save_personal_expense(uuid, uuid, text, text, text, bigint, date);

-- Saves a personal expense and posts it to your books. With p_expense_id null it adds one
-- (idempotent per p_request_id); otherwise it changes yours, as version p_base_version + 1, which
-- must be its latest version (an edit that changes nothing makes no version). p_receipt_id is the
-- receipt it should have (null: none). Returns { id, version, learned }: learned is the rule saved
-- when its category wasn't the one suggested for its merchant ({ merchant, category }), or null.
create or replace function public.save_personal_expense(
  p_expense_id uuid,
  p_request_id uuid,
  p_base_version integer,
  p_title text,
  p_description text,
  p_category text,
  p_merchant text,
  p_payment_method text,
  p_amount_paise bigint,
  p_expense_date date,
  p_receipt_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_merchant text := private.clean_single_line(p_merchant);
  v_key text;
  v_expense public.personal_expenses;
  v_receipt public.receipts;
  v_id uuid;
  v_version integer;
  v_suggested jsonb;
  v_learned jsonb;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save an expense.' using errcode = '42501';
  end if;
  if p_expense_id is null then
    if p_request_id is null then
      raise exception 'A request id is required.' using errcode = '22023';
    end if;
    select e.id, e.version into v_id, v_version from public.personal_expenses e where e.user_id = v_user and e.creation_request_id = p_request_id;
    if v_id is not null then
      return jsonb_build_object('id', v_id, 'version', v_version, 'learned', null);
    end if;
  end if;

  if v_title is null or char_length(v_title) > 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Give the expense a title of up to 60 characters.' using errcode = '22023';
  end if;
  if v_description is not null and char_length(v_description) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if v_merchant is not null and (char_length(v_merchant) > 80 or v_merchant ~ '[[:cntrl:]]') then
    raise exception 'Keep the merchant''s name to 80 characters.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_payment_method is null or p_payment_method not in ('upi', 'cash', 'debit_card', 'credit_card', 'net_banking', 'wallet', 'other') then
    raise exception 'Pick how you paid.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;

  if p_expense_id is not null then
    select * into v_expense from public.personal_expenses e where e.id = p_expense_id for update;
    if not found or v_expense.user_id <> v_user then
      raise exception 'You can only change your own expenses.' using errcode = '42501';
    end if;
    if v_expense.status = 'deleted' then
      raise exception 'This expense was deleted.' using errcode = 'PKY18';
    end if;
    if p_base_version is distinct from v_expense.version then
      raise exception 'This expense was changed since you opened it. Look at it again, then make your change.' using errcode = 'PKY31';
    end if;
  end if;
  -- It may keep a category you've since deleted, but not be given one.
  if p_category is null
     or (not private.category_usable(v_user, p_category) and (p_expense_id is null or p_category is distinct from v_expense.category)) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;

  if p_receipt_id is not null then
    select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
    if not found or v_receipt.user_id <> v_user then
      raise exception 'You can only attach your own receipts.' using errcode = '42501';
    end if;
    if v_receipt.expense_id is not null then
      raise exception 'This receipt has been split into a group expense, so it can''t be a personal expense too.' using errcode = 'PKY28';
    end if;
    if v_receipt.personal_expense_id is not null and v_receipt.personal_expense_id is distinct from p_expense_id then
      raise exception 'This receipt is already attached to another expense.' using errcode = 'PKY28';
    end if;
    if v_receipt.status <> 'confirmed' then
      raise exception 'Check and confirm the receipt before attaching it.' using errcode = 'PKY28';
    end if;
  end if;

  if p_expense_id is null then
    insert into public.personal_expenses
      (user_id, title, description, category, merchant, payment_method, amount_paise, expense_date, creation_request_id)
    values (v_user, v_title, v_description, p_category, v_merchant, p_payment_method, p_amount_paise, p_expense_date, p_request_id)
    on conflict (user_id, creation_request_id) do nothing
    returning id into v_id;
    if v_id is null then -- the same request, sent twice at the same moment
      select e.id, e.version into v_id, v_version from public.personal_expenses e where e.user_id = v_user and e.creation_request_id = p_request_id;
      return jsonb_build_object('id', v_id, 'version', v_version, 'learned', null);
    end if;
    v_version := 1;
    insert into public.personal_expense_versions
      (expense_id, user_id, version, change, title, description, category, merchant, payment_method, amount_paise, expense_date, status)
    values (v_id, v_user, 1, 'created', v_title, v_description, p_category, v_merchant, p_payment_method, p_amount_paise, p_expense_date, 'recorded');
  else
    v_id := p_expense_id;
    v_version := v_expense.version;
    if (v_expense.title, v_expense.description, v_expense.category, v_expense.merchant, v_expense.payment_method,
        v_expense.amount_paise, v_expense.expense_date)
       is distinct from
       (v_title, v_description, p_category, v_merchant, p_payment_method, p_amount_paise, p_expense_date) then
      v_version := v_expense.version + 1;
      update public.personal_expenses
         set title = v_title, description = v_description, category = p_category, merchant = v_merchant,
             payment_method = p_payment_method, amount_paise = p_amount_paise, expense_date = p_expense_date,
             version = v_version
       where id = v_id;
      insert into public.personal_expense_versions
        (expense_id, user_id, version, change, title, description, category, merchant, payment_method, amount_paise, expense_date, status)
      values (v_id, v_user, v_version, 'edited', v_title, v_description, p_category, v_merchant, p_payment_method, p_amount_paise, p_expense_date, 'recorded');
    end if;
  end if;

  -- Its receipt: the one named, or none.
  update public.receipts r set personal_expense_id = null
   where r.personal_expense_id = v_id and r.id is distinct from p_receipt_id;
  if p_receipt_id is not null then
    update public.receipts r set personal_expense_id = v_id
     where r.id = p_receipt_id and r.personal_expense_id is distinct from v_id;
  end if;

  -- A category other than the one suggested for its merchant is a correction: remembered as your
  -- rule for that merchant. Only when the expense is added, or its merchant or category changed.
  v_key := private.merchant_key(v_merchant);
  if v_key is not null
     and private.category_usable(v_user, p_category)
     and (p_expense_id is null
          or p_category is distinct from v_expense.category
          or v_key is distinct from private.merchant_key(v_expense.merchant)) then
    v_suggested := private.suggest_category(v_user, v_merchant, v_title);
    if v_suggested ->> 'category' is distinct from p_category then
      insert into public.personal_merchant_rules (user_id, merchant, merchant_key, category, origin)
      values (v_user, v_merchant, v_key, p_category, 'learned')
      on conflict (user_id, merchant_key) do update
        set merchant = excluded.merchant, category = excluded.category, origin = 'learned', updated_at = now();
      v_learned := jsonb_build_object('merchant', v_merchant, 'category', p_category);
    end if;
  end if;

  perform private.sync_personal_expense_journal(v_id);
  return jsonb_build_object('id', v_id, 'version', v_version, 'learned', v_learned);
end;
$$;

-- Deletes one of your personal expenses: a last version marks it deleted, its entry is reversed,
-- and its receipt is freed. Deleting it again does nothing.
create or replace function public.delete_personal_expense(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expense public.personal_expenses;
begin
  if v_user is null then
    raise exception 'Sign in to delete an expense.' using errcode = '42501';
  end if;
  select * into v_expense from public.personal_expenses e where e.id = p_expense_id for update;
  if not found or v_expense.user_id <> v_user then
    raise exception 'You can only delete your own expenses.' using errcode = '42501';
  end if;
  if v_expense.status = 'deleted' then
    return;
  end if;
  update public.personal_expenses
     set status = 'deleted', deleted_at = now(), version = v_expense.version + 1
   where id = p_expense_id;
  insert into public.personal_expense_versions
    (expense_id, user_id, version, change, title, description, category, merchant, payment_method, amount_paise, expense_date, status)
  values (p_expense_id, v_user, v_expense.version + 1, 'deleted', v_expense.title, v_expense.description, v_expense.category,
          v_expense.merchant, v_expense.payment_method, v_expense.amount_paise, v_expense.expense_date, 'deleted');
  update public.receipts r set personal_expense_id = null where r.personal_expense_id = p_expense_id;
  perform private.sync_personal_expense_journal(p_expense_id);
end;
$$;

-- The category suggested for an expense from its merchant (or its title): { category, source,
-- pattern } (see private.suggest_category). Null when signed out.
create or replace function public.suggest_personal_category(p_merchant text, p_title text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.suggest_category((select auth.uid()), left(p_merchant, 200), left(p_title, 200))
   where (select auth.uid()) is not null;
$$;

revoke all on function public.save_personal_expense(uuid, uuid, integer, text, text, text, text, text, bigint, date, uuid) from public, anon;
grant execute on function public.save_personal_expense(uuid, uuid, integer, text, text, text, text, text, bigint, date, uuid) to authenticated;
revoke all on function public.delete_personal_expense(uuid) from public, anon;
grant execute on function public.delete_personal_expense(uuid) to authenticated;
revoke all on function public.suggest_personal_category(text, text) from public, anon;
grant execute on function public.suggest_personal_category(text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: your categories and rules
--
-- Error codes: 42501 not signed in, or not yours · 22023 a value is invalid (the message says
-- which) · PKY18 the category was deleted.
-- ---------------------------------------------------------------------------------------------

-- Adds a category of your own (p_category_id null) or renames / re-emojis one; returns its id.
-- Adding one with the name of one you deleted brings that one back. Adding one you already have
-- (same name and emoji) returns it.
create or replace function public.save_personal_category(p_category_id text, p_name text, p_emoji text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_name text := private.clean_single_line(p_name);
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_category public.personal_categories;
  v_same public.personal_categories;
  v_built_in text;
  v_id text;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to change your categories.' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) > 30 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Give the category a name of up to 30 characters.' using errcode = '22023';
  end if;
  if v_emoji is null or char_length(v_emoji) > 16 or v_emoji ~ '[[:space:][:cntrl:]]' then
    raise exception 'Pick an emoji for the category.' using errcode = '22023';
  end if;
  select c.name into v_built_in from public.personal_categories c where c.user_id is null and lower(c.name) = lower(v_name);
  if v_built_in is not null then
    raise exception '“%” is already a category.', v_built_in using errcode = '22023';
  end if;

  if p_category_id is not null then
    select * into v_category from public.personal_categories c where c.id = p_category_id for update;
    if not found or v_category.user_id is distinct from v_user then
      raise exception 'You can only change your own categories.' using errcode = '42501';
    end if;
    if v_category.archived_at is not null then
      raise exception 'This category was deleted.' using errcode = 'PKY18';
    end if;
  end if;

  select * into v_same from public.personal_categories c
   where c.user_id = v_user and c.archived_at is null and lower(c.name) = lower(v_name) and c.id is distinct from p_category_id;
  if found then
    if p_category_id is null and v_same.emoji = v_emoji and v_same.name = v_name then
      return v_same.id;
    end if;
    raise exception 'You already have a category called “%”.', v_same.name using errcode = '22023';
  end if;

  if p_category_id is not null then
    update public.personal_categories set name = v_name, emoji = v_emoji where id = p_category_id;
    return p_category_id;
  end if;

  -- One you deleted, with this name: bring it back.
  select * into v_category from public.personal_categories c
   where c.user_id = v_user and c.archived_at is not null and lower(c.name) = lower(v_name)
   order by c.archived_at desc
   limit 1
   for update;
  if found then
    update public.personal_categories set name = v_name, emoji = v_emoji, archived_at = null where id = v_category.id;
    return v_category.id;
  end if;

  if (select count(*) from public.personal_categories c where c.user_id = v_user and c.archived_at is null) >= 50 then
    raise exception 'You can have up to 50 categories of your own. Delete one you don''t use first.' using errcode = '22023';
  end if;
  insert into public.personal_categories (id, user_id, name, emoji)
  values (gen_random_uuid()::text, v_user, v_name, v_emoji)
  returning id into v_id;
  return v_id;
end;
$$;

-- Deletes a category of your own: the expenses that have it keep it, it can't be picked again, and
-- your rules for it are deleted. Deleting it again does nothing.
create or replace function public.delete_personal_category(p_category_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_category public.personal_categories;
begin
  if v_user is null then
    raise exception 'Sign in to change your categories.' using errcode = '42501';
  end if;
  select * into v_category from public.personal_categories c where c.id = p_category_id for update;
  if not found or v_category.user_id is distinct from v_user then
    raise exception 'You can only delete your own categories.' using errcode = '42501';
  end if;
  if v_category.archived_at is not null then
    return;
  end if;
  update public.personal_categories set archived_at = now() where id = p_category_id;
  delete from public.personal_merchant_rules r where r.user_id = v_user and r.category = p_category_id;
end;
$$;

-- Adds or changes your rule for a merchant (p_merchant as you write it); returns its id.
create or replace function public.save_merchant_rule(p_merchant text, p_category text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_merchant text := private.clean_single_line(p_merchant);
  v_key text := private.merchant_key(v_merchant);
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to change your rules.' using errcode = '42501';
  end if;
  if v_key is null or char_length(v_merchant) > 80 or v_merchant ~ '[[:cntrl:]]' then
    raise exception 'Enter the merchant''s name (up to 80 characters).' using errcode = '22023';
  end if;
  if p_category is null or not private.category_usable(v_user, p_category) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;
  if (select count(*) from public.personal_merchant_rules r where r.user_id = v_user) >= 500
     and not exists (select 1 from public.personal_merchant_rules r where r.user_id = v_user and r.merchant_key = v_key) then
    raise exception 'You can have up to 500 rules. Delete some you don''t need first.' using errcode = '22023';
  end if;
  insert into public.personal_merchant_rules (user_id, merchant, merchant_key, category, origin)
  values (v_user, v_merchant, v_key, p_category, 'manual')
  on conflict (user_id, merchant_key) do update
    set merchant = excluded.merchant, category = excluded.category, origin = 'manual', updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Deletes one of your rules. Deleting it again does nothing.
create or replace function public.delete_merchant_rule(p_rule_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_user is null then
    raise exception 'Sign in to change your rules.' using errcode = '42501';
  end if;
  select r.user_id into v_owner from public.personal_merchant_rules r where r.id = p_rule_id;
  if v_owner is null then
    return;
  end if;
  if v_owner <> v_user then
    raise exception 'You can only delete your own rules.' using errcode = '42501';
  end if;
  delete from public.personal_merchant_rules r where r.id = p_rule_id;
end;
$$;

revoke all on function public.save_personal_category(text, text, text) from public, anon;
grant execute on function public.save_personal_category(text, text, text) to authenticated;
revoke all on function public.delete_personal_category(text) from public, anon;
grant execute on function public.delete_personal_category(text) to authenticated;
revoke all on function public.save_merchant_rule(text, text) from public, anon;
grant execute on function public.save_merchant_rule(text, text) to authenticated;
revoke all on function public.delete_merchant_rule(uuid) from public, anon;
grant execute on function public.delete_merchant_rule(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: your personal ledger, with the new fields and your categories
--
-- As in Phase 5B, plus:
--   personal_expenses    each also has merchant, payment_method, version and receipt_id (the
--                        receipt attached to it, if any)
--   personal_categories  the built-in categories and yours, deleted ones too (marked), in order:
--                        { id, name, emoji, built_in, archived }
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_personal_ledger()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.id, m.group_id, m.status
      from public.group_members m
     where m.user_id = (select auth.uid())
       and m.status in ('active', 'left', 'removed')
  ),
  my_entries as (
    select distinct p.entry_id as id
      from public.postings p
      join public.accounts a on a.id = p.account_id
      join mine on mine.id = a.member_id
  ),
  my_expenses as (
    select e.id from public.expenses e join mine on mine.id = e.paid_by
    union
    select ep.expense_id from public.expense_participants ep join mine on mine.id = ep.member_id
  ),
  my_refunds as (
    select r.id from public.expense_refunds r where r.expense_id in (select id from my_expenses)
    union
    select r.id from public.expense_refunds r join mine on mine.id = r.received_by
  ),
  my_settlements as (
    select s.id from public.settlements s join mine on mine.id in (s.from_member_id, s.to_member_id)
  ),
  people as (
    select mine.id from mine
    union select e.paid_by from public.expenses e where e.id in (select id from my_expenses)
    union select ep.member_id from public.expense_participants ep where ep.expense_id in (select id from my_expenses)
    union select r.received_by from public.expense_refunds r where r.id in (select id from my_refunds)
    union select s.member_id from public.expense_refund_shares s where s.refund_id in (select id from my_refunds)
    union select s.from_member_id from public.settlements s where s.id in (select id from my_settlements)
    union select s.to_member_id from public.settlements s where s.id in (select id from my_settlements)
    union select a.member_id from public.postings p join public.accounts a on a.id = p.account_id
           where p.entry_id in (select id from my_entries)
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group_id', g.id,
               'member_id', mine.id,
               'membership_status', mine.status,
               'name', g.name,
               'emoji', g.emoji,
               'theme', g.theme,
               'group_status', g.status)
             order by g.name, g.id)
        from mine join public.groups g on g.id = mine.group_id
    ), '[]'::jsonb),
    'members', coalesce((
      select jsonb_agg(private.ledger_member_json(people.id) order by people.id) from people
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(private.ledger_entry_json(my_entries.id) order by my_entries.id) from my_entries
    ), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(private.ledger_expense_json(e.id) order by e.expense_date desc, e.created_at desc, e.id)
        from public.expenses e where e.id in (select id from my_expenses)
    ), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(private.ledger_refund_json(r.id) order by r.refund_date desc, r.created_at desc, r.id)
        from public.expense_refunds r where r.id in (select id from my_refunds)
    ), '[]'::jsonb),
    'settlements', coalesce((
      select jsonb_agg(private.ledger_settlement_json(s.id) order by s.settled_on desc, s.created_at desc, s.id)
        from public.settlements s where s.id in (select id from my_settlements)
    ), '[]'::jsonb),
    'personal_expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id,
               'title', e.title,
               'description', e.description,
               'category', e.category,
               'merchant', e.merchant,
               'payment_method', e.payment_method,
               'amount_paise', e.amount_paise,
               'expense_date', e.expense_date,
               'status', e.status,
               'version', e.version,
               'receipt_id', (select r.id from public.receipts r where r.personal_expense_id = e.id),
               'created_at', e.created_at,
               'updated_at', e.updated_at,
               'deleted_at', e.deleted_at)
             order by e.expense_date desc, e.created_at desc, e.id)
        from public.personal_expenses e
       where e.user_id = (select auth.uid())
    ), '[]'::jsonb),
    'personal_entries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', j.id,
               'kind', j.kind,
               'personal_expense_id', j.personal_expense_id,
               'reverses_entry_id', j.reverses_entry_id,
               'description', j.description,
               'entry_date', j.entry_date,
               'posted_at', j.posted_at,
               'postings', coalesce((
                 select jsonb_agg(jsonb_build_object('account', p.account, 'amount_paise', p.amount_paise) order by p.id)
                   from public.personal_postings p where p.entry_id = j.id
               ), '[]'::jsonb))
             order by j.id)
        from public.personal_journal_entries j
       where j.user_id = (select auth.uid())
    ), '[]'::jsonb),
    'personal_categories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id,
               'name', c.name,
               'emoji', c.emoji,
               'built_in', c.user_id is null,
               'archived', c.archived_at is not null)
             order by c.user_id is not null, c.position, lower(c.name), c.id)
        from public.personal_categories c
       where c.user_id is null or c.user_id = (select auth.uid())
    ), '[]'::jsonb)
  )
  where (select auth.uid()) is not null;
$$;

revoke all on function public.get_personal_ledger() from public, anon;
grant execute on function public.get_personal_ledger() to authenticated;
