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
| `page.tsx` | `/` | Dashboard: four stat cards, recent sales, quick links (Catalog, Inventory and Production only for managers and owners) |
| `login/page.tsx` | `/login` | Sign in or create an account with Supabase. Afterwards it goes back to the page in `?next=`, but only a path on this site (one leading `/`); anything else goes to `/pos` |
| `pos/page.tsx` | `/pos` | The till. Add products (with + / − and a stock limit) or whole bundles, pick a customer (or add one with +), choose a payment method, record the sale. A member's discount comes off the total. Choosing a customer applies their tier: its discount and its price list (the **Prices** picker, which can also be changed by hand). If offline, the sale is queued and sent later |
| `customers/page.tsx` | `/customers` | Customers with phone, notes, tier, own discount % and points balance, plus visits, total spent and last visit worked out from sales. A customer who has spent enough for a higher tier gets a **Move up** button. Search, add, edit, delete. The Loyalty points card sets how points are earned and what they are worth |
| `tiers/page.tsx` | `/tiers` | Customer tiers: name, discount %, price list, spend to reach, on/off, and how many customers are in each. Add, edit, delete |
| `price-lists/page.tsx` | `/price-lists` | Price lists (for example Reseller): add, rename, delete, and a table of every product with its cost, normal price, price on the list and margin. **Fill in every product** sets them all to the normal price minus a %, rounded to Rp 1.000 |
| `vouchers/page.tsx` | `/vouchers` | Voucher codes: a % or fixed discount, a minimum order and an optional last day. Add, edit, delete, switch off |
| `promos/page.tsx` | `/promos` | Managers and owners. Product promos (a % or an amount off one product, between two optional days, switched on or off) and the stamp card settings |
| `partners/page.tsx` | `/partners` | Managers and owners. Partners (rekanan) who bring sales and earn a commission: sales, money brought in and commission for a period, what is still owed, paying them (a Partner commissions expense) and taking a payment back |
| `locations/page.tsx` | `/locations` | Managers and owners. Branches (shops with their own till) and warehouses (stock only): add, edit, switch off, delete. Units and value at cost at each place, and a table of every product's stock at each place |
| `transfers/page.tsx` | `/transfers` | Managers and owners. Move stock between the main shop, branches and warehouses, and take a transfer back |
| `consignment/page.tsx` | `/consignment` | Managers and owners. Goods left with a partner shop to sell (stock out; record what sold as a sale to them, and what came back) and a supplier's goods left with us (stock in; record what sold as a bill to them, and what goes back) |
| `shifts/page.tsx` | `/shifts` | Open a shift with the cash in the drawer, record cash in or out, close it by counting. Shows a recap (sales, money by payment method, discounts, tax, unpaid) and past shifts with any cash missing or extra |
| `debts/page.tsx` | `/debts` | Two tabs: customers who still owe for "pay later" sales, and supplier bills not paid yet. Record payments against either, and add supplier bills |
| `assets/page.tsx` | `/assets` | Owner only. The fixed asset register: add (cost, value at the end, useful life with the Indonesian tax groups as presets, straight line or declining balance, paid from cash, bank, the owner or opening balances), edit, sell or write off (with the gain or loss), take a sale back, delete, and a year-by-year depreciation schedule |
| `capital/page.tsx` | `/capital` | Owner only: the owner's own money put in or taken out, with the balance |
| `settings/page.tsx` | `/settings` | Tax (PPN) added to each sale, rounding of totals, the receipt footer, and for invoices: the business details printed at the top, the default payment details and the default days to pay |
| `bundles/page.tsx` | `/bundles` | Bundles: a name, a price and the products inside. Shows how much the customer saves; Hide keeps a bundle but takes it off the POS |
| `catalog/page.tsx` | `/catalog` | Product list with Edit and Delete on each row, one form that both adds and edits (price and cost / HPP), and a Categories card (add, rename, delete). Managers see each product's HPP and margin |
| `inventory/page.tsx` | `/inventory` | Stock levels, low-stock warning, stock adjustments and their history |
| `stock-count/page.tsx` | `/stock-count` | Stock counts (stock opname): past and open counts with what was missing or extra, and a form to start a new one for products, materials or both |
| `stock-count/[countId]/page.tsx` | `/stock-count/<id>` | One count sheet: type what is on each shelf (or **Same** when it matches), see the difference and its value at cost, save as you go, then **Finish count** to set the stock. Filters for items not counted yet and items that differ |
| `sales/page.tsx` | `/sales` | Sales list with totals for today or the last 50 |
| `sales/[saleId]/page.tsx` | `/sales/<id>` | One receipt, with member discount, points used and points earned. **Print receipt** prints just the receipt; the WhatsApp button opens WhatsApp with the receipt as a message, addressed to the customer's number when there is one. `[saleId]` in the folder name means "any value here", read with `use(params)` |
| `orders/page.tsx` | `/orders` | Everyone on the team. Orders from the online store: waiting, confirmed, done and turned down. Confirm as paid (choose how) or pay later, turn down with a reason the customer sees, mark picked up or delivered, WhatsApp the customer with a ready-made message, open the sale. Looks again every 30 seconds |
| `online-store/page.tsx` | `/online-store` | Managers and owners. Switch the online store on or off; its address, name, tagline, WhatsApp number, pickup and/or delivery, and checkout instructions; the link to open, copy or share; which products are on it and their description there |
| `shop/[slug]/page.tsx` | `/shop/<address>` | Public: no login and no sidebar. The page customers order from (section 20) |
| `shop/[slug]/order/[orderId]/page.tsx` | `/shop/<address>/order/<id>` | Public. One order's progress for the customer, with a WhatsApp button to the shop. Looks again every 20 seconds |
| `invoices/page.tsx` | `/invoices` | Invoices and quotes: what is still to collect, what is overdue, open quotes, and the list with filters and search |
| `invoices/new/page.tsx`, `invoices/[invoiceId]/edit/page.tsx` | `/invoices/new`, `/invoices/<id>/edit` | Both show `invoice-editor.tsx`: customer, dates, product lines at any price, discount, notes, with the total worked out as you type. `?kind=quote` starts a quote |
| `invoices/[invoiceId]/page.tsx` | `/invoices/<id>` | The printable document, with what can be done next: issue, record a payment, mark a quote sent / accepted / declined, turn a quote into an invoice, edit, delete, print or save as PDF, send on WhatsApp |
| `invoices/document-badge.ts` | | The status label and colour shown for a document (Draft, Sent, Unpaid, Overdue, Paid, ...) |
| `analytics/page.tsx` | `/analytics` | Revenue for a chosen period, a seven-day bar chart, payment mix, top receipts |
| `reports/page.tsx` | `/reports` | Reports for a chosen period: summary (revenue, gross and net profit), profit and loss, sales by product with profit, payment methods, sales by day, stock on hand (retail and cost value), production. Each table exports to CSV, and Print gives a plain version. See section 9 |
| `accounting/page.tsx` | `/accounting` | Owner only. The books: balance sheet, profit and loss, cash flow, trial balance, journal and ledger for a chosen period, each printable and as CSV. The balance sheet checks stock in the books against stock on hand and can correct it. See section 14 |
| `accounting/entries/page.tsx` | `/accounting/entries` | Owner only. Manual journal entries (opening balances, equipment, loans, bank fees, tax paid, cash put in the bank), with ready-made templates. Debits must equal credits before it saves |
| `staff/page.tsx` | `/staff` | Managers and owners. The people who work for the shop: name, job, phone, start date, still working or left, and the login they use (for commission). The owner also sets pay: monthly salary or daily wage, allowance, overtime rate, absence deduction and commission % |
| `attendance/page.tsx` | `/attendance` | Managers and owners. A day's sheet: status for each person (present, late, sick, permission, leave, absent), clock-in and clock-out with Now buttons, overtime hours and a note; plus the month so far for everyone |
| `payroll/page.tsx` | `/payroll` | Owner only. A month's payroll worked out from pay settings, attendance and sales, with bonus and deductions typed in; save as draft, pay (records Salaries expenses), undo the payment, and a payslip to print or send on WhatsApp |
| `pricing/page.tsx` | `/pricing` | Pricing calculator: cost per size, new-bottle and refill prices, bundles. Pure calculation, saves nothing |
| `production/page.tsx` | `/production` | Batch planner: how much oil, alcohol and packaging a batch needs and what it costs. Can save the batch, change a saved batch's status, and delete it. Choosing **Finish...** opens `FinishBatchPanel`, which takes the materials out of stock and adds the finished bottles to product stock |
| `expenses/page.tsx` | `/expenses` | Operating expenses (rent, salaries, ads...) for a chosen month: add, edit, delete, totals per category, and how each was paid (cash, QRIS, transfer, card, other). Managers and owners only |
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
| `app-sidebar.tsx` | The sidebar and the phone menu. Exports `AppShell`. **To add a page to the menu, add one entry to the `navGroups` list.** Each entry can have `roles` to limit who sees it. Hidden on `/login` and the public `/shop` pages (`HIDDEN_ON`) |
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
| `supabase/proxy.ts` | `updateSession()`: runs on the server before a page loads. Sends signed-out visitors to `/login` and blocks pages your role cannot use (`roleCanAccess`, sending them to `/pos?access=restricted`). The public online shop (`isPublicPath`: `/shop` and below) is let through without a login |
| `src/proxy.ts` | Tells Next.js to run `updateSession` and for which URLs (`matcher`): every page, leaving out only Next's own build files (`/_next/static`, `/_next/image`) and the favicon. A file added to `public/` also goes through it, so a signed-out visitor is sent to `/login` instead of getting it; add its name to the matcher's list if the login page or the shop needs it. In this Next.js version the file is called `proxy`; older versions called it `middleware` |

**Features** — each has a repository (the functions pages call):

| File | Functions | Use |
| --- | --- | --- |
| `catalog/types.ts` | `CatalogProduct` | The shape of a product: id, name, category, price, cost (HPP), stock, sku |
| `catalog/repository.ts` | `refreshCatalog`, `getCachedCatalog`, `createCatalogProduct`, `updateCatalogProduct`, `deleteCatalogProduct`, `getCatalogCategories`, `createCatalogCategory`, `renameCatalogCategory`, `deleteCatalogCategory` | Everything for products and categories. `refreshCatalog` also saves a copy in the browser so the POS works offline |
| `catalog/demo-products.ts` | `demoProducts` | Four sample perfumes |
| `sales/repository.ts` | `CartLine`, `cartTotals`, `toSalePayload`, `recordSale` | Cart rows, the subtotal / member discount / total sum, turning a cart into a sale (same product at the same price becomes one item with a quantity), and saving it |
| `customers/repository.ts` | `getCustomers`, `createCustomer`, `updateCustomer`, `deleteCustomer`, `getCustomerStats`, `getLoyaltySettings`, `saveLoyaltySettings`, `pointsEarned`, `maxRedeemable` | Customers, their own discount, tier and points, and the points rules. Stats come from the sales table, so they never drift |
| `locations/repository.ts` | `getLocations`, `createLocation`, `updateLocation`, `deleteLocation`, `getLocationStock`, `stockAt`, `getDeviceLocationId`, `setDeviceLocationId`, `usableDeviceLocation`, `getTransfers`, `transferStock`, `undoTransfer` | Branches and warehouses, the stock at each place (the main shop has the total minus everything elsewhere), the shop this device's till is at, and transfers |
| `partners/repository.ts` | `getPartners`, `createPartner`, `updatePartner`, `deletePartner`, `getPartnerSales`, `getPartnerPayouts`, `payPartner`, `undoPartnerPayout`, `commissionFor`, `partnerStats`, `partnerOwed` | Partners, the commission rule (same as `record_sale()`), and what each has earned and been paid |
| `consignment/repository.ts` | `getConsignments`, `createConsignment`, `sellConsignment`, `recordSupplierSold`, `returnConsignment`, `deleteConsignment`, `consignmentSalePayload`, `lineLeft`, `consignmentTotals`, `lineQuantities` | Consignment both ways. A partner paying for consigned goods is a sale through `recordSale` with `consignmentId` |
| `promos/repository.ts` | `getPromos`, `createPromo`, `updatePromo`, `deletePromo`, `promoStatus`, `promoPrice`, `bestPromo`, `getStampSettings`, `saveStampSettings`, `stampsEarned`, `fullCards` | Product promos and the stamp card, and the rules for a promo price and the stamps a sale earns |
| `tiers/repository.ts` | `getTiers`, `createTier`, `updateTier`, `deleteTier`, `tierOf`, `memberDiscountPct`, `customerPriceLevelId`, `tierToReach` | Customer tiers, and the rules for which discount and price list a customer gets and which tier they have spent enough for |
| `price-lists/repository.ts` | `getPriceLevels`, `createPriceLevel`, `renamePriceLevel`, `deletePriceLevel`, `saveLevelPrices`, `levelPrice` | Price lists and the price of each product on them |
| `settings/repository.ts` | `getStoreSettings`, `saveStoreSettings`, `getVouchers`, `createVoucher`, `updateVoucher`, `deleteVoucher`, `voucherProblem`, `findVoucher` | Store settings (checkout and invoices) and vouchers |
| `invoices/repository.ts` | `getInvoices`, `getInvoice`, `saveInvoice`, `issueInvoice`, `setQuoteStatus`, `deleteInvoice`, `documentTotals`, `paymentState`, `invoiceFromQuote` | Invoices and quotes, and the maths for their totals and payment status |
| `stock-counts/repository.ts` | `getStockCounts`, `getStockCount`, `startStockCount`, `saveStockCount`, `completeStockCount`, `deleteStockCount`, `lineDifference`, `countSummary` | Stock counts, and the maths for differences and their value at cost |
| `whatsapp.ts` | `whatsappNumber`, `whatsappLink` | Links that open WhatsApp with a receipt, invoice or quote typed in |
| `shifts/repository.ts` | `getOpenShift`, `getShifts`, `getShiftDetail`, `openShift`, `addCashMove`, `closeShift`, `summarizeShift` | Cash shifts and the maths for a shift's recap |
| `debts/repository.ts` | `getReceivables`, `getSalePayments`, `recordSalePayment`, `getPayables`, `createPayable`, `deletePayable`, `payPayable` | Money owed both ways, and payments against it |
| `assets/repository.ts` | `getAssets`, `createAsset`, `updateAsset`, `deleteAsset`, `setAssetDisposal`, `depreciationSchedule`, `accumulatedAt`, `depreciationIn`, `disposalResult`, `assetStatus`, `yearlySchedule`, `LIFE_PRESETS` | Fixed assets and the depreciation maths the books use |
| `online-store/repository.ts` | `getOnlineSettings`, `saveOnlineSettings`, `getOnlineListings`, `saveOnlineListing`, `getStorefront`, `placeOnlineOrder`, `getPublicOrder`, `getOnlineOrders`, `acceptOnlineOrder`, `setOnlineOrderStatus`, `onlineTotals`, `normalizePhone`, `slugify` | The online store: its settings, the public shop and order pages, and the orders coming in |
| `capital/repository.ts` | `getCapitalMoves`, `createCapitalMove`, `deleteCapitalMove`, `capitalBalance` | The owner's own money in and out |
| `bundles/repository.ts` | `getBundles`, `createBundle`, `updateBundle`, `deleteBundle`, `regularPrice`, `bundleLines` | Bundles, and the maths that splits a bundle's price across its products |
| `sales/history.ts` | `getRecentSales`, `getSaleDetail`, `getSalesInRange` | Read the latest 50 sales, one receipt, or every sale (with its items) between two dates |
| `reports/summary.ts` | `buildSalesReport`, `buildProfitAndLoss`, `localDateKey`, `startOfLocalDay`, `addDays` | Pure maths: adds loaded sales up into totals, per day, per product and per payment method, with cost of goods and profit; `buildProfitAndLoss` then takes off expenses. No database |
| `expenses/repository.ts` | `getExpensesInRange`, `createExpense`, `updateExpense`, `deleteExpense`, `expenseCategoryLabels` | Operating expenses, by date range |
| `materials/repository.ts` | `getMaterials`, `createMaterial`, `updateMaterial`, `deleteMaterial`, `getSuppliers`, `createSupplier`, `updateSupplier`, `deleteSupplier`, `getMaterialMovements`, `recordMaterialMovement` | Raw materials, suppliers and the material stock log. Stock only changes through `recordMaterialMovement`, so every change is logged |
| `reports/csv.ts` | `toCsv`, `downloadCsv` | Turns table rows into a `.csv` file the browser downloads |
| `accounting/accounts.ts` | `ACCOUNTS`, `accountByKey`, `expenseAccount` | The fixed chart of accounts (codes 1-xxxx to 6-xxxx, names in both languages) |
| `accounting/journal.ts` | `buildJournal`, `profitAndLoss`, `balanceSheet`, `cashFlow`, `trialBalance`, `ledger`, `stockCheck` | Pure maths: turns the shop's records into balanced journal entries, and adds them up into the reports. No database |
| `staff/repository.ts` | `getStaff`, `createStaff`, `updateStaff`, `deleteStaff`, `getAttendance`, `saveAttendance`, `clearAttendance`, `getSalesByUser` | Staff, their pay settings (owner only) and attendance, and sales before tax per login for commission |
| `staff/payroll.ts` | `workOutPayslip`, `netPay`, `monthRange`, `getPayrollRuns`, `savePayrollRun`, `payPayrollRun`, `undoPayrollPayment`, `deletePayrollRun` | The payslip maths and the monthly payroll runs |
| `accounting/repository.ts` | `getAccountingSources`, `getJournalEntries`, `saveJournalEntry`, `deleteJournalEntry` | Loads every record the books are built from, and saves the manual entries |
| `inventory/repository.ts` | `getInventoryMovements`, `adjustInventory` | Stock history and manual stock changes |
| `production/calculator.ts` | `calculateProduction`, `unitCostsForReceipts`, `blendedCost` | Pure maths: from bottle counts and costs to litres of liquid, packaging needed and total cost; splitting a finished batch's cost over its bottles; averaging a new cost with stock on hand. No database |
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
| `20261126000400_loyalty_and_batch_costing.sql` | Table `loyalty_settings`; `customers.points`; `sales.points_earned`, `points_redeemed`, `points_discount`; `record_sale()` replaced again to handle points (and to refuse a total that does not match its items and discount); `complete_production_batch()` now updates product cost from `unit_cost` |
| `20261127000100_checkout_shifts_debts.sql` | Tables `store_settings`, `vouchers`, `shifts`, `shift_cash_moves`, `sale_payments`, `payables`, `payable_payments`, `capital_moves`. Sales gain QRIS and transfer, a note, voucher, tax, rounding, `paid_amount`, `owed`, `shift_id` and `due_on`. `record_sale()` replaced again and now checks tax, rounding and the voucher. New functions: `record_sale_payment()`, `open_shift()`, `add_shift_cash_move()`, `close_shift()`, `pay_payable()` |
| `20261127000200_invoices_and_stock_counts.sql` | Tables `invoices`, `invoice_items`, `stock_counts`, `stock_count_lines`; `store_settings` gains `invoice_header`, `invoice_notes`, `invoice_due_days`. New functions: `save_invoice()`, `issue_invoice()` (records the invoice through `record_sale()`), `set_quote_status()`, `start_stock_count()`, `save_stock_count()`, `complete_stock_count()` |
| `20261127000300_price_levels_and_tiers.sql` | Tables `price_levels`, `product_prices`, `customer_tiers`; customers gain `tier_id`. Triggers check that a tier's price list and a customer's tier belong to the same store. New function `set_level_prices()`. `record_sale()` is unchanged |
| `20261127000400_accounting.sql` | Tables `journal_entries`, `journal_lines` (owner only) and function `save_journal_entry()`, which checks that debits equal credits and that every account is in the chart. Payables gain `material_movement_id`, so a bill for an unpaid purchase points at the purchase. `record_material_movement()` now returns the new movement's id |
| `20261127000500_staff_and_payroll.sql` | Tables `staff` (managers), `staff_pay` (owner only), `attendance` (one row per person per day), `payroll_runs` and `payslips` (owner only). Expenses gain `payment_method`. Functions `save_payroll_run()`, `pay_payroll_run()` (one Salaries expense per payslip) and `undo_payroll_payment()` |
| `20261127000600_stamps_and_promos.sql` | Tables `product_promos` and `stamp_settings` (members read, managers change). Customers gain `stamps`; sales gain `stamps_earned`, `stamps_redeemed` and `stamp_discount`. `record_sale()` replaced again (version 5) with two more arguments, `target_stamp_cards` and `target_stamp_discount`, both defaulting to 0, so 15-argument calls (such as `issue_invoice`) still work |
| `20261128000100_consignment_and_partners.sql` | Tables `partners` (members read, managers change), `partner_payouts`, `consignments`, `consignment_lines` and `consignment_moves` (managers read; written only by functions). Sales gain `partner_id`, `partner_commission` and `consignment_id`; payables gain `consignment_id`; expenses gain the `commissions` category. `record_sale()` replaced again (version 6) with `target_partner_id` and `target_consignment_id`, both defaulting to null. New functions `create_consignment()`, `return_consignment()`, `record_consignment_sold()`, `delete_consignment()`, `pay_partner()`, `undo_partner_payout()`. `save_journal_entry()` accepts the new `expense_commissions` account |
| `20261128000200_locations_and_transfers.sql` | Tables `locations` (members read, managers add and change), `location_stock`, `stock_transfers` and `stock_transfer_lines` (written only by functions). Sales, shifts, inventory movements and stock counts gain `location_id` (null is the main shop); one open shift per shop. Deferred check `check_main_stock()` on `inventory` and `location_stock` keeps the main shop's share at zero or more. `record_sale()` replaced again (version 7) with `target_location_id`; `record_sale_payment()`, `open_shift()`, `add_shift_cash_move()`, `close_shift()`, `adjust_inventory()` and `start_stock_count()` take a location (default null); `complete_stock_count()` counts one place. New functions `main_stock()`, `require_branch()`, `location_label()`, `transfer_stock()`, `undo_stock_transfer()`, `delete_location()` |
| `20261128000300_fixed_assets.sql` | Table `fixed_assets` (owner only): the asset register. No functions: the journal works out the purchase, monthly depreciation and sale from it |
| `20261128000400_online_store.sql` | Tables `online_store_settings` (members read, managers change; the address is unique across all shops), `online_orders` and `online_order_items` (members read; written only by functions). Products gain `sell_online` and `online_description`. Functions `normalize_phone()` and `online_price()` (the best running promo); for visitors without a login `get_storefront()`, `place_online_order()` and `get_online_order()` (granted to `anon`); for the shop `accept_online_order()` (records the sale through `record_sale()`) and `set_online_order_status()` |
| `20261126000200_materials_and_purchasing.sql` | Tables `suppliers`, `materials`, `material_movements`; `record_material_movement()` (changes stock, updates average cost on purchases) and `complete_production_batch()` (uses materials and adds finished stock in one step) |

**Row level security (RLS)** means the database itself checks who is asking. Even if someone bypassed the app, they could not read another shop's data. It is also why the real database returns nothing unless you are signed in.

**Testing the migrations** (`npm run test:migrations`, needs Docker Desktop running). `scripts/migration-tests/run.mjs` starts a throwaway Postgres 17 in Docker (nothing is published outside the machine, and it is removed at the end), adds a small stand-in for what Supabase already provides (`supabase-stand-in.sql`: the `auth` schema, `auth.uid()`, the `anon` / `authenticated` roles and Supabase's default grants), then applies every migration in order, each in its own transaction. Next it checks every `.rpc("...")` call in `src` against the functions in that database: the argument names must match and each function must have exactly one version, because PostgREST finds functions by name. Last, `behaviour-tests.sql` uses the functions as a signed-in owner, manager, staff member and outsider, and as a visitor without a login, so row level security applies, and checks the results (stock, points, stamps, commission, consignment, transfers, shifts, counts, invoices, payroll, production, fixed assets, online orders). Postgres only checks a function's inside when it runs, so a migration that applies can still be broken; this is what catches that (it found an ambiguous `price` variable in `create_consignment()`). Run it before applying new migrations to Supabase, and add checks for new functions at the end of `behaviour-tests.sql`: the steps build on each other, so numbers carry over. `-- --keep` leaves the database up to look around in. It does not cover Supabase's real login service or the API layer itself.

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
| Invoice / quote | yes | yes | drafts and quotes not answered yet; a quote's status | drafts and quotes only | `/invoices` |
| Stock count | yes | yes | the counts, until it is finished | counts not finished yet | `/stock-count` |
| Price list | yes | yes | name and prices | yes (tiers using it go back to normal prices) | `/price-lists` |
| Customer tier | yes | yes | everything | yes (its customers leave it) | `/tiers` |
| Journal entry (manual) | yes | yes | no (delete and enter again) | yes | `/accounting/entries` |
| Staff member | yes | yes | everything (pay: owner only) | yes (attendance too; payslips keep the name) | `/staff` |
| Attendance | yes | yes | yes | yes (Clear) | `/attendance` |
| Payroll run | yes | yes | drafts | drafts (undo the payment first) | `/payroll` |
| Product promo | yes | yes | everything | yes (past sales keep their price) | `/promos` |
| Stamp card settings | saved the first time | yes | yes | no (switch it off) | `/promos` |
| Partner | yes | yes | everything (past sales keep their commission) | only without sales (switch them off instead) | `/partners` |
| Partner payment | yes | yes | no (undo and pay again) | yes, with its expense | `/partners` |
| Consignment | yes | yes | sold and returned counts only | only while nothing is sold or given back | `/consignment` |
| Location (branch or warehouse) | yes | yes | name, type, address, on/off | only with no stock and no history (switch it off instead) | `/locations` |
| Stock transfer | yes | yes | no (undo and move again) | undo, while the goods are still where they went | `/transfers` |
| Fixed asset | yes | yes | everything (past depreciation is worked out again) | yes, with all its entries in the books | `/assets` |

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

**Product cost from production.** When a batch is finished, the Production page works out what one bottle cost to make (`unitCostsForReceipts`). Each material line is valued at the material's average cost, or at the batch plan's figure if it is not taken from stock. Liquid is shared by volume, 30ml bottles and boxes go to 30ml bottles, vials to 10ml bottles, and labels to every bottle. One-time tools are left out. The product's HPP then becomes the weighted average of the stock it had and the new bottles (`blendedCost`). Example: Fig No. 12 had 6 bottles at $22.00; 30 new bottles at $1.96 make it (6 × 22 + 30 × 1.96) ÷ 36 = $5.30. Untick the box to leave costs alone.

**Loyalty points.** Set on the Customers page: how much spend earns one point, and what one point is worth. With Rp 10,000 per point and Rp 100 per point, customers get 1% back. At the POS, a chosen customer's balance is shown and the cashier can spend some or all of it; the points' value comes off after the member discount. Every sale to a customer earns points on what was actually paid. The database checks the balance and works out the points again, so a balance cannot go below zero.

**Still to do.** Promo rules like "buy 2 get 1" are not built yet (product promos and stamp cards are in section 16).

## 11. Money in rupiah, checkout, shifts and debts

These follow what Randu offers (checked in its app, feature by feature) and what a shop selling in Indonesia needs at the till.

**Money is stored in rupiah.** Every amount in the database and the demo store is rupiah, the currency Vinoux buys and sells in. Choosing USD only changes what is shown, converted at today's rate, so a price of Rp 249.000 stays Rp 249.000 however the rate moves. `formatMoney`, `convertInput` and `parseInput` in `locale.tsx` do the converting. Demo data saved before this was converted once, at Rp 16.000 per $1 (see version 10 in `offline/database.ts`).

**The order a sale is worked out in** (`cartTotals` in `sales/repository.ts`, checked again by `record_sale`):

1. Items, at their price (or their share of a bundle's price)
2. Minus the member discount (a % of the items)
3. Minus the voucher (a % or a fixed amount, of what is left)
4. Minus points spent
5. Plus tax (PPN %) on what is left after all discounts
6. Rounded to the nearest Rp 100, 500 or 1.000, if switched on

Example with 11% tax and rounding to Rp 1.000: Rp 349.000 − voucher 10% (Rp 34.900) = Rp 314.100; + tax Rp 34.551 = Rp 348.651; rounded up by Rp 349 to Rp 349.000.

**Tax is not revenue.** It is collected for the tax office, so reports take it out of revenue and show it separately. Points are also earned on what was spent before tax.

**Pay later.** With a customer chosen, "Pay later" records the sale (stock goes down) with nothing paid. It then shows on the Debts page and on the receipt as still to pay, until payments (`recordSalePayment`) cover it. Every payment, at the till or later, is a row in `sale_payments`. That is what shift recaps add up, so money is counted on the day it actually arrives.

**Shifts.** Opening a shift records the cash already in the drawer. Sales and payments while it is open are linked to it. Closing works out what should be in the drawer (opening cash + cash payments + cash in − cash out) and compares it with what was counted. Selling without an open shift still works; those sales are just not in any recap.

**Supplier bills.** Add a bill on the Debts page, or tick "Not paid yet" when recording a material purchase: the stock and average cost are updated straight away, and the bill waits on the Debts page until it is paid.

**Put aside.** "Put aside" at the POS keeps the current cart on this device (`heldSales`), so the next customer can be served. It is not sent to the database.

**Still to do:** see the end of section 12.

## 12. Invoices, quotes and stock counts

Both follow Randu's Invoice and Stock Opname screens, shaped for how Vinoux sells: invoice lines are products from the catalog, so an issued invoice moves stock like a sale.

**Quotes and invoices** (`/invoices`). Each has a number (QUO-2026-0001, INV-2026-0001, counted again from 1 each year), a customer, product lines at any price (for example a reseller price), a discount (% or rupiah), notes, a date and a due date. For a quote the due date is how long the prices hold. Tax uses the rate in Settings, where the business details printed at the top, the default payment details and the default days to pay are set too. Choosing a member fills in their member discount.

- A quote never touches stock. Mark it sent, accepted or declined. **Turn into invoice** copies it into a new draft invoice dated today and marks the quote accepted.
- A draft invoice can be changed or deleted freely. **Issue invoice** (`issue_invoice`, one transaction) records it through `record_sale` as a "pay later" sale for the customer: stock goes down, the customer owes the total on the Debts page, points are earned as on any sale, and reports count it on the day it is issued. The invoice keeps the tax and total it was issued with. If there is not enough stock, nothing happens and the product is named.
- Payments are recorded on the invoice (or on the Debts page, or the receipt) with `recordSalePayment`, so they show in shift recaps like any other payment. The status follows them: Unpaid, Partly paid, Paid, or Overdue after the due date.
- An issued invoice cannot be changed or deleted, because it is a sale. There is no credit note yet.
- Lines are products only. Charges such as delivery are not a line type yet.

**Stock counts** (`/stock-count`). Starting a count makes a sheet with a line for every active product and/or every material. Type what is on the shelf and **Save counts** as you go; **Same** copies the system number when the shelf matches. Nothing changes until the count is finished, and the differences shown compare with the stock right now. **Finish count** (`complete_stock_count`, one transaction) sets each counted item's stock to the count, logs every difference (products as `stock_take` in `/inventory`, materials as `adjustment`, shown as "Stock take", in `/materials`) and keeps the stock and unit cost of that moment on the sheet, so it reads the same later. Lines left empty are not changed. The value of the differences is worked out at cost (HPP for products, average cost for materials). It is shown on the sheet but not yet put into the profit and loss report.

**Seen in Randu:** the online store is in section 20.

## 13. Price lists and customer tiers

These follow Randu's "Diskon per Pelanggan" (customer tiers) and its extra price types on each product (delivery, marketplace, custom), shaped for Vinoux: resellers pay a reseller price, regulars move up from Silver to Gold.

**Price lists** (`/price-lists`). A price list gives products a second price. A product with no price on the list sells at its normal price. `levelPrice(product, level)` is the one place that decides.

**Customer tiers** (`/tiers`). A tier has a discount %, an optional price list and a spend to reach. Customers are put in a tier on the Customers page.

- **Discount.** A customer's member discount is the bigger of their tier's and their own (`memberDiscountPct`), so a personal deal is not lost by joining a tier. It comes off the whole sale, exactly like the member discount before tiers.
- **Prices.** Choosing a customer at the POS or in the invoice editor switches the cart to their tier's price list and re-prices it (bundles keep their bundle price). The **Prices** picker changes it by hand.
- **Moving up.** When a customer's total spend reaches a higher tier's spend to reach, the Customers page says so with a **Move up** button (`tierToReach`). Nobody is moved automatically. Tiers with no spend to reach (like Reseller) are never suggested.
- **Switched off tiers** give no discount and no price list, but their customers stay in them.

**Nothing changes in how sales are saved.** `record_sale` already stores each item at the price it was sold at, so price lists and tiers only change what the POS and invoices put in the cart. Changing a price list later does not change past sales. As before, the server does not check unit prices or the member discount against the catalog; only managers and owners can change prices and tiers.

## 14. Accounting

These follow Randu's accounting reports (journal, ledger, trial balance, profit and loss, balance sheet, cash flow). The owner only sees them, because they show the owner's capital and drawings.

**The journal is worked out, not stored.** `buildJournal()` turns every record into a balanced double-entry entry each time the page opens, so the books always agree with the sales, expenses and stock pages. The rules are listed at the top of `src/lib/accounting/journal.ts`. In short:

- **Sale:** customers owe us the total, or cash / bank for what was paid at the till (payments within 2 minutes of the sale), and sales discounts / sales, tax collected (PPN), rounding. Plus cost of goods sold / stock of perfumes, at the cost (HPP) stored on each sold item.
- **Later payment:** cash (cash payments) or bank (QRIS, transfer, card, other) / customers owe us.
- **Expense:** the expense account for its category / cash or bank, by how it was paid. Expenses recorded before that was asked count as cash; the owner's capital does too. Paid payroll arrives here as Salaries expenses.
- **Material bought:** stock of materials / cash, or / we owe suppliers when "Not paid yet" was ticked (the bill points at the purchase through `material_movement_id`).
- **Production:** stock of perfumes / stock of materials, at the cost of the materials used.
- **Stock change or stock count:** stock differences against the stock account, at today's cost for products and the average cost for materials.
- **Other supplier bill:** other supplier bills / we owe suppliers. **Bill paid:** we owe suppliers / cash or bank.
- **Owner's capital:** cash / owner's capital, and owner's drawings / cash.

**Manual entries** (`/accounting/entries`) are only for what the app cannot know: opening balances, equipment, loans, bank fees, PPN or PPh paid, cash put in the bank. They are stored in `journal_entries` and `journal_lines` and must balance.

**Opening stock and the stock check.** Stock that was on the shelves before the shop started recording is not in the books, so the stock accounts start too low (even below zero after the first sales). When the balance sheet is shown up to today, it compares stock in the books with stock on hand at today's cost. **Correct the books** posts the difference, either as opening stock (to opening balances, dated on the first day of records; profit does not change) or as a stock difference (dated today; it changes profit). Later differences usually come from changing a product's HPP by hand.

**The reports.** Profit and loss counts sales on the day they were made (accrual), so it matches the Reports page: revenue there is the sales total minus tax, which equals sales minus discounts plus rounding here. The balance sheet shows profit not as a closing entry but as profit of earlier years plus profit of this year, so it always balances. The cash flow follows cash and bank and groups each change by where the money came from or went. The trial balance shows every account's balance on its debit or credit side.

**Report lists come from the chart.** Profit and loss and the balance sheet take their accounts from the chart of accounts by type, so a new account (like Partner commissions) shows up in them on its own. Before, the operating expenses were a hand-written list that left Partner commissions out of profit and loss.

**Not covered yet:** cash moves inside a shift (cash in / out of the drawer is not an expense; record real expenses on the Expenses page), and refunds.

## 15. Staff, attendance and payroll

These follow Randu's staff features (AppSensi attendance reports, staff performance), shaped for a small perfume shop where some people sell at the till and some make perfume.

**Staff** (`/staff`) are records of their own, not logins: a production helper does not need an account. A staff member can be linked to a login so the sales rung up under it count for their commission. Pay settings are in a separate table (`staff_pay`) that only the owner can read, so managers can keep the staff list and attendance without seeing pay.

**Attendance** (`/attendance`) is one record per person per day: present, late, sick, permission (izin), leave (cuti) or absent (alpa), with optional clock-in and clock-out times and overtime hours. **Clock in now** saves straight away; everything else is saved with **Save day**.

**Payroll** (`/payroll`, owner only) works out a payslip for every active staff member with pay for one month (`workOutPayslip` in `src/lib/staff/payroll.ts`):

- **Base:** monthly staff get their salary; daily staff get their day rate times the days worked (present or late).
- **Allowance:** the monthly allowance. **Overtime:** hours times the overtime rate.
- **Commission:** the % of sales before tax rung up under their login that month (`getSalesByUser`; in demo mode every sale counts as the one demo login's).
- **Deductions:** monthly staff lose the absence deduction for each day absent; anything else (a cash advance being paid back) is typed in. **Bonus** is typed in too.
- **Take-home** is base + allowance + overtime + commission + bonus − deductions, never below zero. `save_payroll_run` checks it adds up.

**Paying** (`pay_payroll_run`) records one Salaries expense per payslip, dated the day paid and with the payment method chosen. So pay shows on the Expenses page, in the profit and loss on the Reports page, and in the books (from cash or bank). **Undo payment** deletes those expenses and puts the run back to draft, keeping what was typed in. A paid run cannot be changed or deleted until its payment is undone.

**Not covered yet:** staff clocking in on their own phone (with location or photo, like Randu's AppSensi app), cash advances (kasbon) as their own records, BPJS and PPh 21 calculations, and leave balances.

## 16. Promos and stamp cards

These follow Randu's per-product promos and stamp card (kartu stempel), the two kinds of promotion it has besides vouchers and bundles.

**Product promos** (`/promos`). A promo takes a percentage or a rupiah amount off each unit of one product, from a first day to a last day (either can be left empty for no limit), and can be switched off without deleting it. The list shows each promo as Running, starting on a later day, Ended or Off.

At the POS (`tillPrice` in `src/app/pos/page.tsx`) a product's price is its price-list price, or the best running promo on its normal price when that is lower. **A promo and a price list do not add up**, so resellers on a cheaper list do not get both. The product card shows the price with the normal price struck through and the promo's name, and the cart line says which promo it came from. The member discount, vouchers, stamp cards and points still come off the cart as usual. Bundles keep their bundle price. The database needs no promo rules: `record_sale()` already records each item at the price it was sold at, so receipts, reports and profit use the promo price.

**Stamp card.** Switched on, with the number of stamps that fill a card (1 to 100) and what a full card is worth in rupiah. A customer gets one stamp for each item, or one stamp for each sale of at least a minimum spend before tax. Only sales to a chosen customer earn stamps. The POS shows the customer's card (filled dots up to 20 stamps) and how many full cards they have; ticking **Use a full card** takes the card's value off the sale. It comes off after the voucher and before points, and never more than what is left to pay.

`record_sale()` (version 5) counts stamps in the same transaction as the sale: it checks the customer has a full card, that the card's discount is no more than its value and that the sale's discount covers it, then takes the card's stamps off and adds the new ones. The demo store follows the same rules. The receipt shows the stamp card discount and the stamps earned, and the Customers page shows each customer's stamps under their points.

**Order of discounts at checkout** (`cartTotals`): items (at price-list or promo prices), minus the member discount, minus the voucher, minus a stamp card, minus points, plus tax on what is left, then rounding.

**Not covered yet:** promos on a whole category, "buy 2 get 1" offers, happy-hour times within a day, and stamp cards that expire.

## 17. Consignment and partners

These follow Randu's consignment report ("titipan ke konsumen & dari supplier") and its partner report ("penjualan dan fee komisi berdasarkan rekanan").

**Consignment out: our goods left with a partner shop** (`/consignment`, "Left with partners"). Choose the customer holding the goods (a shop or reseller, set up on the Customers page), the products, how many and the price they pay for each one that sells. Stock comes off the shelf straight away, so the POS cannot sell what is at the partner's. Later:

- **Record sold** makes a sale to the partner through `record_sale()` with `target_consignment_id`. The sale uses the agreed prices, the store's tax and rounding, and no member discount, points or stamps. It can be paid now or put on the Debts page as pay later. Instead of lowering shelf stock again, `record_sale()` counts the units as sold on the consignment. The receipt, reports and profit treat it like any other sale, at each product's cost (HPP).
- **Record returned** puts what did not sell back on the shelf.
- Once everything is sold or back, the consignment is settled.

**Consignment in: a supplier's goods left with us** ("From suppliers"). Choose the supplier, the products and what we pay for each one that sells. Stock goes up, and that price becomes the product's cost (HPP), averaged with any stock already on the shelf, so profit on these sales is right. The POS sells them as usual. **Record sold** asks how many sold (it suggests what is no longer on the shelf) and makes one bill to the supplier on the Debts page. **Give back** takes what did not sell off the shelf.

**In the books.** Consigned goods moving are not booked: ours at a partner's are still our stock, and a supplier's never were. The balance sheet's stock check adds our goods at partners and leaves out suppliers' goods on the shelf. A bill for a supplier's goods that sold goes to stock of perfumes / we owe suppliers, because their sale at the POS already took them off our stock at cost; together that is the cost of goods sold, against what we owe.

**Partners** (`/partners`). A partner earns a commission on each sale they bring: a percentage of what was spent before tax, or a fixed amount per sale (never more than the sale). The cashier picks the partner at the POS, and `record_sale()` stores the commission on the sale (`partner_commission`), so changing the rate later does not change past sales. The page shows each partner's sales, money brought in and commission for a period, and what is still owed overall. **Pay** records a payout and a "Partner commissions" expense (account 6-1250) through `pay_partner()`, never more than is owed. **Undo** takes the payment and its expense back; deleting that expense on the Expenses page does the same. A WhatsApp button sends a partner their statement.

**Commission counts when it is paid.** Profit and the books show commission on the day it is paid out, like other expenses, not on the day of the sale.

**Not covered yet:** adding more goods to an open consignment (record a new one), a partner's own login, commission on invoices, and different rates per product.

## 18. Branches, warehouses and transfers

These follow Randu's outlets (cabang) and warehouses (gudang).

**Where stock is.** The main shop is not stored as a location: in the database `location_id` null means the main shop, so everything recorded before branches existed still means the main shop. A product's stock in the catalog (`inventory.quantity`) is the **total across every place**. Each branch or warehouse keeps its own share in `location_stock`, and the main shop has the rest: the total minus everything elsewhere (`main_stock()` in the database, `stockAt()` in the app). This way production, purchases, consignment, invoices and the catalog keep working unchanged, at the main shop. A deferred check (`check_main_stock()`, run when the transaction ends) refuses anything that would leave the main shop below zero, such as selling at the main shop what is really at a branch.

**Locations** (`/locations`). A **branch** is another shop with its own till, stock and shifts; a **warehouse** only holds stock and cannot sell. Switching a location off keeps its stock and history but stops selling there and moving stock in. A location can only be deleted with no stock and no history. The page shows units and value at cost at each place, and every product's stock at each place.

**Transfers** (`/transfers`). Move stock from one place to another the moment it is recorded (TRF-0001, TRF-0002 ...). The total does not change, so transfers are not in the journal and do not change profit. **Undo** takes one back while the goods are still where they went.

**Selling at a branch.** Each device remembers which shop its till is at (`getDeviceLocationId`, kept in the browser). The POS shows "Selling at" once there is a branch; it then shows each product's stock at that shop, and `record_sale()` (version 7, `target_location_id`) takes the sale off that shop's stock as well as the total. **Shifts** are per shop: one open shift at each, and a sale or a later payment goes to the shift open where it was taken. The Shifts page uses the same choice ("Till at").

**Stock changes and counts at a place.** The Inventory page shows where each product's stock is and adjusts stock at a chosen place (`adjust_inventory()` with a location). A stock count is of one place's shelves: finishing it sets that place's stock to what was counted and moves the total by the difference. Materials are kept at the main shop, so only a main-shop count can include them.

**Reports.** The Reports and Sales pages filter by location. With one location chosen, profit and loss leaves out expenses (they are for the whole business), so its net profit is before expenses. With all locations, Reports adds a sales-by-location table (revenue before tax, profit after product cost).

**Not covered yet:** transfers that are sent and received in two steps, a separate price list or catalog per branch, materials at branches, consignment from a branch (it always comes from and goes back to the main shop), and renaming the main shop.

## 19. Fixed assets and depreciation

These follow Randu's asset register (aset tetap, penyusutan). The owner only, like the books.

**The register** (`/assets`). Each asset has a cost, the day it was bought, what it should still be worth at the end (often 0), a useful life in months and a method. The Indonesian tax groups are offered as presets (group 1 is 4 years, group 2 is 8, group 3 is 16, group 4 and permanent buildings 20); they are a guide, not tax advice. "Paid from" says where the money came from: cash, bank, the owner's own money (booked as owner's capital), or owned before the books started (booked against opening balances).

**Depreciation** (`depreciationSchedule` in `src/lib/assets/repository.ts`) starts in the month the asset was bought and is worked out in whole rupiah:

- **Straight line:** cost minus the value at the end, spread evenly over the months; the rounding evens out so the total is exact. Example: a Rp 4.800.000 machine over 4 years is Rp 100.000 a month.
- **Declining balance** (saldo menurun): each year of the asset's life takes 2 / years of what is left at the start of that year, a twelfth each month, never below the value at the end, and the rest in the last month. Example: a Rp 12.000.000 laptop over 4 years is Rp 500.000 a month in its first year, Rp 250.000 in the second, Rp 125.000 in the third, and Rp 62.500 in the fourth with Rp 812.500 in its last month.

**In the books** (`buildJournal`). The purchase is booked on the day it was bought (equipment / cash, bank, owner's capital or opening balances). Each month's depreciation of all assets is one entry on the month's last day (depreciation / equipment worn down), so this month's appears in reports once that day is reached. Selling or writing one off books what it fetched into cash or bank, takes out its cost and what had worn down, and puts the difference to other income (a gain) or other expenses (a loss); depreciation stops the month before. In the cash flow, buying and selling assets are investing. Nothing is stored in the journal: editing or deleting an asset changes its entries everywhere.

**Not covered yet:** assets on the Reports page's profit and loss (it shows the Expenses page only; the Accounting page includes depreciation), revaluation, and assets bought on credit (record the bill on the Debts page and the asset as paid from cash when it is paid).

## 20. Online store

This follows Randu's online shop (toko online), shaped for selling over WhatsApp and Instagram: customers order on a page, the shop confirms on WhatsApp, and a confirmed order becomes a normal sale. There is no online payment. Customers pay the way the checkout instructions say (usually a bank transfer), and the shop checks the money has arrived before confirming.

**Setting it up** (`/online-store`, managers). Choose an address (`/shop/<address>`: 3 to 40 lower-case letters, numbers or dashes, and no two shops on Biznizer can share one), the name and tagline at the top, the WhatsApp number customers message, pickup and/or delivery, and instructions shown at checkout (how to pay, where to pick up, delivery areas). Switching the store off keeps the settings; the page then says the shop is not taking orders. Every product is on the store until it is unticked there, and each can have a description customers see.

**The customer's side** (`/shop/<address>`, no login, no sidebar). Products at the price after the best running promo (the same one the till would give), whether they are in stock, search and category chips. The page is told at most 20 of each product, so it never shows the real stock. The basket and the customer's name and number are remembered on their phone (localStorage), so a half-finished order survives a reload. Placing an order sends the basket to `place_online_order()`, which:

- works out the prices itself from the catalog and promos, so a changed page cannot change them;
- checks stock at the main shop (orders never take stock from a branch);
- refuses a sixth waiting order from the same number, a basic guard against spam;
- is safe to retry: the order id is made on the phone, so sending it twice gives the same order.

The customer then sees `/shop/<address>/order/<id>`: where the order is (sent, confirmed, picked up or delivered, or turned down with the shop's reason), the items and total, and a button to send the order to the shop on WhatsApp. The id is random and only the customer is given it, and the page never shows their number or address.

**The shop's side** (`/orders`, the whole team, like the till). New orders wait under **Waiting**. **Confirm** (`accept_online_order()`) finds the customer by WhatsApp number, or adds them, then records the order through `record_sale()` at the main shop, with today's tax and rounding, paid (choose how) or owed, and the note "Online order WEB-0001". From then on it is an ordinary sale: stock goes down (and is checked again), the customer earns points and stamps, and it is in reports, the books and the Debts page. **Turn down** changes no stock, and the reason is shown to the customer. **Mark picked up** or **Mark delivered** closes it. Each order has a WhatsApp button with a message ready for where the order is.

**In demo mode** the store, the product listings and the orders are in Dexie (`demoOnlineSettings`, `demoOnlineListings`, `demoOnlineOrders`), so the shop page only works in the same browser as the app.

**Not covered yet:** delivery fees on the order (agree them on WhatsApp; the sale holds the items only), product photos, online payment through a payment gateway, holding stock for waiting orders (it is checked when ordering and again when confirming), orders from a branch's stock, and stronger bot protection than the limit per number.

## 21. How to do common things

- **Add a page:** create `src/app/<name>/page.tsx`, start it with `<AppNav title="..." />`, then add it to `navGroups` in `src/components/app-sidebar.tsx`. If it should be restricted, also add its path to `roleCanAccess` in `src/lib/supabase/proxy.ts`. A public page (no login) goes in `HIDDEN_ON` in the sidebar file and in `isPublicPath` in `src/lib/supabase/proxy.ts` instead, and must get its data only through security-definer functions granted to `anon`, like the online store's.
- **Add a new kind of data:** write a migration for the table, add a repository function in `src/lib`, add the matching function in `src/lib/demo/store.ts` (and a table in `src/lib/offline/database.ts`), then call the repository function from the page.
- **Show a price:** `const { formatMoney } = useLocale();` then `{formatMoney(product.price)}`.
- **Change a colour or the glass look:** edit `src/app/globals.css`.
- **Before committing:** run `npm run lint` and `npm run build`.
- **Before applying migrations to Supabase:** run `npm run test:migrations` (Docker Desktop must be running). When a migration adds or changes a database function, add checks for it at the end of `scripts/migration-tests/behaviour-tests.sql`.
