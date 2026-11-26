# Biznizer code notes

A guide to what each file in this project does and how the pieces fit together. Read sections 1 to 3 first; after that, section 5 is a file-by-file reference you can dip into.

## 1. What the app is

Biznizer is a small business tool for a perfume shop: a point of sale (POS), a product catalog, stock tracking, sales reports, a pricing calculator and a production planner.

It is built with:

| Piece | What it is | Why it is here |
| --- | --- | --- |
| **Next.js** (App Router) | The web framework | Turns each folder in `src/app` into a page |
| **React** | The UI library | Every page is a React component |
| **TypeScript** | JavaScript with types | Catches mistakes before the code runs |
| **Tailwind CSS** | Styling through class names | `className="p-5 text-sm"` instead of separate CSS files |
| **Supabase** | Hosted database and login | Stores products, sales, stock and users |
| **Dexie** | A wrapper around the browser's own database (IndexedDB) | Lets the POS work offline, and holds demo data |
| **Zod** | Checks that data has the right shape | Used to validate the settings in `.env.local` |

## 2. The three layers

Almost every feature follows the same path:

```
Page (src/app/.../page.tsx)        what you see and click
        |
        v
Repository (src/lib/.../repository.ts)   one function per action, e.g. recordSale()
        |
        v
Supabase (the real database)  OR  demo store (this browser only)
```

- **Pages** never talk to the database directly. They call a repository function.
- **Repositories** are the only place that knows how data is stored. Each function starts with one line that decides where to go:

  ```ts
  if (isAuthDisabled()) return demoRecordSale(payload);   // demo mode
  // ...otherwise the real Supabase code runs
  ```

This is why the app can run with or without a database: the pages do not change, only the bottom layer does.

## 3. Demo mode (login switched off)

Set in `.env.local`:

```
NEXT_PUBLIC_AUTH_DISABLED=true
```

When this is `true`:

- No login screen. `/login` sends you to the dashboard.
- You are treated as an **owner**, so every page and sidebar link is available.
- All data lives in **this browser only** (IndexedDB). Nothing is sent to Supabase.
- The first visit copies in four sample perfumes so there is something to sell.
- To wipe the demo data: browser DevTools, Application tab, IndexedDB, delete the `biznizer` database (or clear site data).

To go back to real login and real data, set it to `false` or delete the line, then restart `npm run dev`.

Do not turn this on in a deployed site: anyone who opened it would be an "owner" (of their own empty demo data, not your real data, but the real app would be unusable).

Note: at the time of writing, the Supabase address in `.env.local` does not resolve (the project may be paused, deleted or mistyped). Until that is fixed, demo mode is the only way the app has data.

## 4. Ideas that appear all over the code

**Money is stored in US dollars.** Every price and cost in the code and database is a USD number. `useLocale()` gives three helpers for showing and typing it in the chosen currency:

- `formatMoney(usd)` turns a stored number into text like `$68.00` or `IDR 984,386`.
- `convertInput(usd)` gives the number to put inside an input box.
- `parseInput(text)` turns what the user typed back into USD.

**Two languages.** Every word on screen comes in English and Indonesian. The sidebar has the switch: a language icon, then an English (UK flag) and an Indonesia button. The choice is saved in the browser.

- Text written straight into a page: `const { t } = useLocale();` then `{t("Save", "Simpan")}`.
- Text kept in state, like a status line or an error: store both versions with `text("Saved", "Tersimpan")` and show it with `{tx(status)}`. A plain string would stay in whichever language was active when it was set.
- Dates: `formatDate(value)`. Payment methods and roles: `paymentLabel("cash")`, `roleLabel("owner")`. Both follow the language.
- Values saved to the database (`cash`, `manual_adjustment`, `planned` ...) stay in English; only what is shown is translated.

**Roles.** A user is `owner`, `manager` or `staff`.

| Area | staff | manager | owner |
| --- | --- | --- | --- |
| Dashboard, Analytics, POS, Sales | yes | yes | yes |
| Catalog, Inventory, Pricing, Production, Reports | no | yes | yes |
| Team | no | no | yes |

The rule is enforced in three places: the database (Supabase policies), the server (`src/lib/supabase/proxy.ts`), and the sidebar (which just hides links you cannot use).

**`"use client"`** at the top of a file means the component runs in the browser, so it can use state, clicks and browser storage. Every page here is a client component.

**`useState` / `useEffect` / `useMemo`.**

- `useState` holds a value that changes (the cart, a form field). Changing it redraws the page.
- `useEffect` runs code after the page appears, usually to load data.
- `useMemo` remembers the result of a calculation until its inputs change.

**The `setTimeout(..., 0)` pattern in `useEffect`.** Many pages load data like this:

```ts
useEffect(() => {
  const task = window.setTimeout(() => void loadSales(), 0);
  return () => window.clearTimeout(task);
}, []);
```

It means "load right after the page is drawn, and cancel if the page is closed first". The delay keeps the project's lint rules happy about changing state inside an effect.

**`@/`** in an import means the `src` folder, so `@/lib/env` is `src/lib/env.ts`.

## 5. File by file

### Project root

| File | Use |
| --- | --- |
| `package.json` | Lists the libraries and the commands: `npm run dev` (start), `npm run build` (production build), `npm run lint` (check code style) |
| `.env.local` | Your private settings: Supabase address, key, store ID and the demo-mode switch. Not committed to git |
| `.env.example` | A template showing which settings exist, with no real values |
| `next.config.ts` | Next.js settings. Empty for now |
| `tsconfig.json` | TypeScript settings, including the `@/` shortcut |
| `eslint.config.mjs` | Lint rules |
| `postcss.config.mjs` | Lets Tailwind process the CSS |
| `AGENTS.md`, `CLAUDE.md` | Instructions for AI coding tools, not used by the app |
| `*.html` at the root | Standalone tools that open directly in a browser and are separate from the app: `vinoux_pricing_calculator_v2.html` (the original pricing calculator that `/pricing` was ported from), `perfume_production_planner.html`, `vinoux_style_sheet.html`, `variant_label_design_briefs.html` |
| `supabase/migrations/` | The SQL that builds the database. See section 6 |

### `src/app` — the pages

Each folder is a URL. `src/app/pos/page.tsx` is the page at `/pos`.

| File | URL | Use |
| --- | --- | --- |
| `layout.tsx` | every page | The outer shell. Loads fonts and global styles, and wraps every page in `LocaleProvider` (language and currency) and `AppShell` (the sidebar) |
| `globals.css` | every page | Colours, the page background, and the reusable "glass" classes (see below) |
| `page.tsx` | `/` | Dashboard: four stat cards, recent sales, quick links |
| `login/page.tsx` | `/login` | Sign in or create an account with Supabase |
| `pos/page.tsx` | `/pos` | The till. Add products (with + / − and a stock limit) or whole bundles, pick a customer (or add one with +), choose a payment method, record the sale. A member's discount comes off the total. If offline, the sale is queued and sent later |
| `customers/page.tsx` | `/customers` | Customers with phone, notes and member discount %, plus visits, total spent and last visit worked out from sales. Search, add, edit, delete |
| `bundles/page.tsx` | `/bundles` | Bundles: a name, a price and the products inside. Shows how much the customer saves; Hide keeps a bundle but takes it off the POS |
| `catalog/page.tsx` | `/catalog` | Product list with Edit and Delete on each row, one form that both adds and edits (price and cost / HPP), and a Categories card (add, rename, delete). Managers see each product's HPP and margin |
| `inventory/page.tsx` | `/inventory` | Stock levels, low-stock warning, stock adjustments and their history |
| `sales/page.tsx` | `/sales` | Sales list with totals for today or the last 50 |
| `sales/[saleId]/page.tsx` | `/sales/<id>` | One receipt. `[saleId]` in the folder name means "any value here", read with `use(params)` |
| `analytics/page.tsx` | `/analytics` | Revenue for a chosen period, a seven-day bar chart, payment mix, top receipts |
| `reports/page.tsx` | `/reports` | Reports for a chosen period: summary (revenue, gross and net profit), profit and loss, sales by product with profit, payment methods, sales by day, stock on hand (retail and cost value), production. Each table exports to CSV, and Print gives a plain version. See section 9 |
| `pricing/page.tsx` | `/pricing` | Pricing calculator: cost per size, new-bottle and refill prices, bundles. Pure calculation, saves nothing |
| `production/page.tsx` | `/production` | Batch planner: how much oil, alcohol and packaging a batch needs and what it costs. Can save the batch, change a saved batch's status, and delete it. Choosing **Finish...** opens `FinishBatchPanel`, which takes the materials out of stock and adds the finished bottles to product stock |
| `expenses/page.tsx` | `/expenses` | Operating expenses (rent, salaries, ads...) for a chosen month: add, edit, delete, totals per category. Managers and owners only |
| `materials/page.tsx` | `/materials` | Raw materials with stock, average cost and value. Three forms: record a purchase, adjust (stock take or spill), add or edit a material. Shows the movement log |
| `suppliers/page.tsx` | `/suppliers` | Suppliers with what you have spent with each and when you last bought. Add, edit, delete |
| `team/page.tsx` | `/team` | Owners add users, change their role, and remove them |

**Colour tokens.** Colours are named tokens defined at the top of `globals.css` (`text-ink`, `text-muted`, `text-subtle`, `text-brand-strong`, `bg-brand-soft`, `border-ink/10` ...), not raw hex. The full list, what each is for, and the accessibility rules are in `design-system/biznizer/MASTER.md`.

**Glass classes in `globals.css`** (use these instead of repeating styles):

| Class | Use |
| --- | --- |
| `surface` | The standard frosted card |
| `surface-dark` | The dark green summary card |
| `inset-panel` | A lighter box inside a card (tables, list rows) |
| `glass-bar`, `glass-sidebar` | The sticky page header and the sidebar |
| `segmented` | A group of toggle buttons; the pressed one has `aria-pressed="true"` |
| `field`, `input-field` | Input boxes |
| `pill` | Small status label |
| `no-print`, `print-only` | Hide something when printing, or show it only when printing |
| `primary-btn`, `secondary-btn`, `nav-link`, `sidebar-link` | Buttons and links |

### `src/components` — shared UI

| File | Use |
| --- | --- |
| `app-sidebar.tsx` | The sidebar and the phone menu. Exports `AppShell`. **To add a page to the menu, add one entry to the `navGroups` list.** Each entry can have `roles` to limit who sees it. Hidden on `/login` |
| `top-nav.tsx` | `AppNav`: the sticky header at the top of each page (title, subtitle, optional status on the right) |
| `locale-controls.tsx` | `LanguageSwitch` (language icon plus a flag button per language, also on the login page) and `LocaleControls` (language plus the $ / Rp currency switch, in the sidebar) |
| `flags.tsx` | The UK and Indonesia flags, drawn as SVG because Windows does not show flag emoji |

### `src/lib` — logic and data

**Settings and shared state**

| File | Use |
| --- | --- |
| `env.ts` | Reads `.env.local` and checks it. `getPublicEnv()` returns the Supabase settings, `getStoreId()` returns the store ID if it is a valid UUID, `isAuthDisabled()` says whether demo mode is on |
| `locale.tsx` | `LocaleProvider` and `useLocale()`. Holds the language and currency, fetches the live USD to IDR rate, remembers your choices in the browser, and provides `formatMoney`, `convertInput`, `parseInput` |

**Supabase connection**

| File | Use |
| --- | --- |
| `supabase/client.ts` | `createClient()` for code running in the browser |
| `supabase/server.ts` | `createClient()` for code running on the server (reads login cookies). Not used by any page yet |
| `supabase/auth.ts` | `getCurrentUserRole()`, `getTeamMembers()`, `setTeamMemberRole()` (adds a member or changes their role), `removeTeamMember()` |
| `supabase/proxy.ts` | `updateSession()`: runs on the server before a page loads. Sends signed-out visitors to `/login` and blocks pages your role cannot use |
| `src/proxy.ts` | Tells Next.js to run `updateSession` and for which URLs (`matcher`). Today the list is only `/pos`, `/catalog` and `/login`, so the other pages are protected by the database rules and the page's own role check, not by this file. In this Next.js version the file is called `proxy`; older versions called it `middleware` |

**Features** — each has a repository (the functions pages call):

| File | Functions | Use |
| --- | --- | --- |
| `catalog/types.ts` | `CatalogProduct` | The shape of a product: id, name, category, price, cost (HPP), stock, sku |
| `catalog/repository.ts` | `refreshCatalog`, `getCachedCatalog`, `createCatalogProduct`, `updateCatalogProduct`, `deleteCatalogProduct`, `getCatalogCategories`, `createCatalogCategory`, `renameCatalogCategory`, `deleteCatalogCategory` | Everything for products and categories. `refreshCatalog` also saves a copy in the browser so the POS works offline |
| `catalog/demo-products.ts` | `demoProducts` | Four sample perfumes |
| `sales/repository.ts` | `CartLine`, `cartTotals`, `toSalePayload`, `recordSale` | Cart rows, the subtotal / member discount / total sum, turning a cart into a sale (same product at the same price becomes one item with a quantity), and saving it |
| `customers/repository.ts` | `getCustomers`, `createCustomer`, `updateCustomer`, `deleteCustomer`, `getCustomerStats` | Customers and their member discount. Stats come from the sales table, so they never drift |
| `bundles/repository.ts` | `getBundles`, `createBundle`, `updateBundle`, `deleteBundle`, `regularPrice`, `bundleLines` | Bundles, and the maths that splits a bundle's price across its products |
| `sales/history.ts` | `getRecentSales`, `getSaleDetail`, `getSalesInRange` | Read the latest 50 sales, one receipt, or every sale (with its items) between two dates |
| `reports/summary.ts` | `buildSalesReport`, `buildProfitAndLoss`, `localDateKey`, `startOfLocalDay`, `addDays` | Pure maths: adds loaded sales up into totals, per day, per product and per payment method, with cost of goods and profit; `buildProfitAndLoss` then takes off expenses. No database |
| `expenses/repository.ts` | `getExpensesInRange`, `createExpense`, `updateExpense`, `deleteExpense`, `expenseCategoryLabels` | Operating expenses, by date range |
| `materials/repository.ts` | `getMaterials`, `createMaterial`, `updateMaterial`, `deleteMaterial`, `getSuppliers`, `createSupplier`, `updateSupplier`, `deleteSupplier`, `getMaterialMovements`, `recordMaterialMovement` | Raw materials, suppliers and the material stock log. Stock only changes through `recordMaterialMovement`, so every change is logged |
| `reports/csv.ts` | `toCsv`, `downloadCsv` | Turns table rows into a `.csv` file the browser downloads |
| `inventory/repository.ts` | `getInventoryMovements`, `adjustInventory` | Stock history and manual stock changes |
| `production/calculator.ts` | `calculateProduction` | Pure maths: from bottle counts and costs to litres of liquid, packaging needed and total cost. No database |
| `production/repository.ts` | `getProductionBatches`, `createProductionBatch`, `completeProductionBatch`, `setProductionBatchStatus`, `deleteProductionBatch` | Load, save, finish, update and delete batches. Each batch carries `requirements` (material needed per kind) |
| `offline/database.ts` | `offlineDatabase` | The browser database (Dexie). Tables: `pendingSales` (sales waiting to sync), `catalogProducts` (offline copy of the catalog), and the `demo*` tables used by demo mode |
| `demo/store.ts` | `demoGetCatalog`, `demoRecordSale`, ... | The demo-mode version of every repository function. Mirrors what Supabase does: a sale lowers stock, an adjustment writes a movement, and so on |

## 6. The database (`supabase/migrations`)

Migrations are SQL files that run in date order to build the database.

| File | Adds |
| --- | --- |
| `20260911000100_initial_catalog.sql` | Tables: `organizations`, `stores`, `organization_members`, `categories`, `products`, `inventory`. Turns on row level security so users only see their own organization's data |
| `20260912000100_role_permissions.sql` | `store_member_role()` (returns your role) and policies: everyone in the store can read, only managers and owners can change products, categories and stock |
| `20260912000200_team_permissions.sql` | Only owners can change who is a member |
| `20260913000100_sales.sql` | Tables `sales` and `sale_items`, and `record_sale()`, which saves a sale and its items in one step |
| `20260915000100_production_batches.sql` | Table `production_batches` |
| `20260916000100_inventory_adjustments.sql` | Table `inventory_movements` and `adjust_inventory()`, which changes stock and logs why |
| `20261126000100_profit_and_expenses.sql` | `products.cost`, `sale_items.unit_cost`, a new `record_sale()` that copies the product's cost into each sale line, and table `expenses` (managers and owners only) |
| `20261126000300_customers_and_bundles.sql` | Tables `customers` and `bundles`; `sales.customer_id` and `sales.discount`; `record_sale()` replaced to take a customer and a discount (the old version is dropped so there are not two) |
| `20261126000200_materials_and_purchasing.sql` | Tables `suppliers`, `materials`, `material_movements`; `record_material_movement()` (changes stock, updates average cost on purchases) and `complete_production_batch()` (uses materials and adds finished stock in one step) |

**Row level security (RLS)** means the database itself checks who is asking. Even if someone bypassed the app, they could not read another shop's data. It is also why the real database returns nothing unless you are signed in.

## 7. Following one action end to end: recording a sale

1. You click a product on `/pos`. `addToCart` adds it to the `cart` state.
2. You click **Record sale**. `startSale` in `src/app/pos/page.tsx` calls `toSalePayload` to build the sale, with a new random ID.
3. It calls `recordSale(payload)` in `src/lib/sales/repository.ts`.
4. `recordSale` checks `isAuthDisabled()`:
   - **Demo mode:** `demoRecordSale` lowers stock and saves the sale in the browser.
   - **Real mode:** it calls the database function `record_sale`.
5. If that fails or you are offline, the sale is stored in `pendingSales` and shows as "queued". When the connection returns, `syncPendingSales` sends it. Because the sale ID was created in step 2, sending it twice cannot create two sales.
6. The POS reloads the catalog so the stock numbers update.
7. `/sales` and `/analytics` read it back through `getRecentSales`.

## 8. What can be created, changed and deleted (CRUD)

CRUD means Create, Read, Update, Delete: the four things you can do to a record.

| Record | Create | Read | Update | Delete | Where |
| --- | --- | --- | --- | --- | --- |
| Product | yes | yes | name, SKU, price, category | yes (archived, see below) | `/catalog` |
| Category | yes | yes | rename | yes | `/catalog` |
| Stock level | set when a product is created | yes | through an adjustment | no | `/inventory` |
| Stock movement | one per adjustment | yes | no | no | `/inventory` |
| Sale | yes | yes | no | no | `/pos`, `/sales` |
| Production batch | yes | yes | status | yes | `/production` |
| Team member | yes | yes | role | yes | `/team` |

Some things are left out on purpose:

- **Sales and stock movements cannot be edited or deleted.** They are the shop's records. If a sale was wrong, the fix is a new entry (a stock adjustment), not rewriting history.
- **Stock is not edited on the product form.** It changes only through a sale or an adjustment, so there is always a logged reason.
- **Deleting a product archives it in Supabase** (`active = false`) instead of removing the row, because old receipts still point at it. It disappears from the catalog and POS. One side effect: its SKU stays taken, so a new product cannot reuse that SKU.
- **Deleting a category keeps its products.** They become "Uncategorized".
- **You cannot remove yourself from the team**, so you cannot lock yourself out.

Every delete button asks twice: the first click turns it into Confirm / Cancel.

No database change was needed for any of this. The existing policies already let managers and owners update and delete products, categories and batches, and let owners manage members.

## 9. Reports

`/reports` answers "how did the shop do between these two dates?".

**How it works**

1. You pick a period: Today, 7 days, 30 days, This month, or Custom dates.
2. The page calls `getSalesInRange(from, to)` to load every sale in that period with its items.
3. `buildSalesReport` in `src/lib/reports/summary.ts` adds them up. The page only displays the result.
4. Stock and production come from the functions the other pages already use (`refreshCatalog`, `getProductionBatches`).

**What each section means**

| Section | Meaning |
| --- | --- |
| Revenue | Sum of sale totals in the period |
| Units sold | Sum of item quantities |
| Average ticket | Revenue divided by number of sales |
| Production spend | Total cost of batches saved in the period, leaving out cancelled ones |
| Sales by product | Units and revenue per product; share is that product's part of revenue |
| Payment methods | Number of sales and revenue per method |
| Sales by day | One row per day, including days with nothing sold |
| Stock on hand | Stock **right now** (not for the period), and its value at selling price |

**Things to know**

- A "day" is a day in the viewer's own time zone. A sale at 11pm counts for that evening, not the next day.
- There is no profit figure, because products do not store what they cost to make. Production spend is shown beside revenue, but it is not the cost of the items sold.
- "Retail value" of stock is what it would sell for, not what it cost.
- Production uses the latest 50 batches, so a very long period could miss older ones.
- CSV amounts are plain numbers in the currency selected in the sidebar, so a spreadsheet can add them up.

## 10. Profit, materials and production

These pieces were added after looking at what tools like Randu offer, picking the parts a perfume maker needs first.

**Profit.** Each product has a cost (HPP), set on the Catalog page. When a sale is recorded, the database copies that cost into the sale line (`sale_items.unit_cost`), so changing a cost later does not rewrite old profit. Reports then work out:

- Revenue − cost of goods sold = **gross profit**
- Gross profit − expenses from the Expenses page = **net profit**

Sales made before costs were tracked have no cost, so the report warns that profit looks higher than it is.

**Why material purchases are not expenses.** Buying 1 L of oil is not a cost yet: it becomes one when the oil is in a bottle that sells. That cost already reaches profit through the product's HPP. Counting the purchase as an expense too would count it twice, so the Expenses page is for running costs only.

**Materials.** Every stock change is a movement: purchase, used in production, stock take, or waste. A purchase updates the average cost: (old stock × old average + bought × price) ÷ new stock. Example: 282.2 ml at $0.09 plus 1,000 ml bought for $120 gives $0.1134 per ml.

**Finishing a batch.** A saved batch remembers how much oil, alcohol, bottles, labels and boxes it needs. Choosing **Finish...** on the Production page suggests a material for each line (matched by its "used as" kind) and lets you say which products the finished bottles go to. One database call (`complete_production_batch`) does it all or nothing, then the batch is locked as completed.

**Customers and member discounts.** Choosing a customer at the POS records who bought. If they are a member (discount above 0%), that percentage comes off the whole sale. The sale stores the discount amount, and `total` is what was paid after it. Reports count revenue after discounts and show how much discount was given. Product revenue in reports shares each sale's discount across its items, so the product rows add up to the revenue total.

**Bundles.** A bundle is a set price for several products. At the POS, adding a bundle adds each product with the price split in proportion to its normal price (`bundleLines`). Example: the Discovery trio is $150 for products normally $68 + $54 + $62 = $184, so each is sold at 150/184 ≈ 81.5% of its price. Stock goes down for each product and each product's profit stays right.

**Still to do.** Product cost is typed in by hand; it is not yet worked out from the batch. Loyalty points or stamp cards, and promo rules like "buy 2 get 1", are not built yet.

## 11. How to do common things

- **Add a page:** create `src/app/<name>/page.tsx`, start it with `<AppNav title="..." />`, then add it to `navGroups` in `src/components/app-sidebar.tsx`. If it should be restricted, also add its path to `roleCanAccess` in `src/lib/supabase/proxy.ts`.
- **Add a new kind of data:** write a migration for the table, add a repository function in `src/lib`, add the matching function in `src/lib/demo/store.ts` (and a table in `src/lib/offline/database.ts`), then call the repository function from the page.
- **Show a price:** `const { formatMoney } = useLocale();` then `{formatMoney(product.price)}`.
- **Change a colour or the glass look:** edit `src/app/globals.css`.
- **Before committing:** run `npm run lint` and `npm run build`.
