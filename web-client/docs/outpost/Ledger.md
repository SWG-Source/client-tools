# Persistent custody and settlement

The named Java entry points run on the owning game object. Each call requires a current signed `galaxy.extension/1` entry for its exact case, its approved original owner binding and the local object pins. Register one persistent authority for each obligation. Scope names must be stable across upgrades. Provision `outpost.extensions.<scope>.entry` with the entry ID and `outpost.extensions.<scope>.pin` with its current fingerprint. Apply the same pair to each designated peer. The actor is an authenticated game character. Event facts such as a quest completion or a boarding result must come from trusted game scripts.

Use [Galaxy extensions](Extensions.md) to declare a ledger feature directly. Every ledger case except M017 accepts an identity-only declaration. These declarations cannot supply an object, settle a payment or authorize a grant. Keep all the actual custody checks below. M017 needs the real owner-controlled power switch with its existing states, provider and cooldown. Keep already approved parent IDs and fingerprints stable across a migration.

## Approval data

Use a UTF-8 file of at most 96 KiB with ASCII content only, no BOM, spaces, empty lines or carriage returns. Put the case ID alone on line one. Follow with one `name=value` line per field in the table order. End every line including the last with LF. Lists use commas with no spaces. Field names and order are exact. The type tags and plus signs are documentation only.

* `t` is a lowercase stock object template under `object/` with at least one directory, a final `.iff`, and at most 259 characters. Use only lowercase letters, digits and underscores within each component.
* `k` is a lowercase key of 1 to 63 characters starting with a letter, then letters, digits or underscores.
* `o` is a positive decimal network ID up to the signed 64-bit limit. Keep it as text in authoring tools.
* `n` is a positive decimal integer through 2147483647. `z` includes zero and allows at most nine decimal digits. No signs or leading zeros.
* `+` means a list of 1 to 24 entries. Slots, card pools, trait keys and seat IDs must be distinct within their lists. Parallel lists match by position.
* Times are seconds on the server calendar. Deadlines are exclusive. The existing power interaction keeps its own millisecond cooldown. Credit totals, product durations and through fares must fit a positive signed 32-bit integer.

| Case | Owner | Field order | Placement and constraints |
| --- | --- | --- | --- |
| M005 | `galaxy.grant/1` | `artist:o print:t limit:n price:n` | One gallery per edition, up to 32 pre-stocked prints. Artist is a player ID. A retired number is never reissued. |
| M017 | `galaxy.interaction/1` | `switch:t lamp:t limit:n` | Power switch and lamp templates. Up to 24 independently pinned fixtures. The parent must approve the owner-only set-power direction and switch template. |
| M033 | `galaxy.grant/1` | `pack:t pool:t+` | One pack with 3 to 24 distinct eligible card templates. Seal when issued. Stock the matching physical cards inside. |
| M035 | `galaxy.custody/1` | `card:t gate:t until:n` | Card holder carries it to the pinned gate. Both uses expire at the same absolute instant. |
| M036 | `galaxy.custody/1` | `fossil:t slot:k` | One protected museum display per final slot and donor credit. |
| M040 | `galaxy.custody/1` | `relic:t duration:n` | One locker per exhibition loan. Duration starts at reservation. An outside recovery desk needs the same entry and pin. |
| M062 | `galaxy.equipment/1` | `slots:k+ wearables:t+` | Equal-length lists in wear order, one independent slot per reversible item. Wearer hosts. |
| M064 | `galaxy.custody/1` | `robe:t slot:k until:n` | Loan is hosted on the exact robe. Pin the wardrobe too. Deadline is absolute. |
| M072 | `galaxy.equipment/1` | `weapon:t prey:t` | One vault per outstanding weapon. Prey is the actual spawned creature object template. Recovery desks need the same pin. |
| M087 | `galaxy.equipment/1` | `cell:k cellType:t slots:k+ sensors:t+ draw:n+ capacity:n` | Wearer hosts. Match sensor slot, template and positive draw lists. Cell slot must differ. Capacity and live repair measurements use the same units. |
| M098 | `galaxy.schematic/1` | `batch:t lifetime:n fresh:k sour:k` | One production register per original batch. Distinct recipe keys. Lifetime starts when production is registered. |
| M124 | `galaxy.ability/1` | `duration:n limit:n` | Donor hosts. Duration is the exclusive validity window. Limit is Force units per channel. |
| M134 | `galaxy.companion/1` | `egg:t beast:t enzymes:t+ colors:z+ traits:k+` | One registry per egg. Use the native incubation egg, original beast control-device template and all four slots of three sessions. See the timing and field rules below. |
| M164 | `galaxy.assembly/1` | `metal:o units:n support:t pieces:n arch:t` | One protected project, one pre-staged arch, at most 32 deposits. Metal is an exact resource type ID. Units and pieces count complete deposited stacks by quantity. |
| M187 | `galaxy.economy/1` | `lot:t minimum:n close:n` | One bank vault per pearl. Minimum is the opening bid. Close is the first excluded instant. |
| M188 | `galaxy.economy/1` | `steel:o units:n price:n close:n` | One bank vault per order. Steel is an exact resource type ID. Price is per unit. Up to 24 uncollected deliveries. Close is exclusive. |
| M190 | `galaxy.economy/1` | `offer:t exchange:t limit:n` | One protected exchange. Left trader offers the first object and pays positive credits up to the limit. Right trader offers the second object. |
| M198 | `galaxy.economy/1` | `limit:n fee:n` | One bank account per order. Limit applies before the disclosed fee. |
| M204 | `galaxy.custody/1` | `room:o period:n terms:n rent:n` | One bank locker per exact suite ID. Duration is period times terms. Charge is rent times terms. Storage uses separate item claims. |
| M271 | `galaxy.rules/1` | `slot:k duration:n` | Player hosts the native collection slot. Duration starts at reservation. After 128 paid drafts use a reviewed in-place migration on the same player and slot. |
| M272 | `galaxy.custody/1` | `rifle:t limit:n` | One bank vault per funded publication and recipient. Limit is author-funded credits in addition to the actual rifle. |
| M404 | `galaxy.custody/1` | `device:o resource:o crawler:t factory:t` | One hold per exact control-device ID. Resource is an exact resource type ID. Match the summoned vehicle template and pin each factory. |
| M408 | `galaxy.contest/1` | `station:t baton:t legs:n` | One station per team and race. The transponder remains inside. The leg count includes the final leg. |
| M430 | `galaxy.ship/1` | `chassis:k slots:z+ parts:t+ originals:k+ space:n+` | Pilot hosts. Match the native chassis key, distinct slot indices from 0 through 7, new templates, existing descriptor names and measured upper bounds on displaced volumes. Pin the terminal. |
| M468 | `galaxy.transit/1` | `ports:o+ seats:o+ fares:n+` | One bank desk per allotment. Two or more legs with one more stop than fares. Each leg has one distinct pinned seat token held in that desk and one exact fare. |

## Receipt and recovery

Use the exact method listed for the case in the decision register. Pass the signed extension ID first. Public methods on `outpost_ledger_receipts` read current state without advancing an operation. Relay and ship also provide `inspectRelay` and `inspectRefit`. Read revision zero for an unused host. Pass the observed revision with a confirmed choice. Keep each offer, publication, boarding and channel token until resolved. A stale revision requires a fresh review.

The immutable receipt contains host, entry, phase, revision, bank-wait flag and server facts. Filter by character and purpose before displaying anything. Never put a full receipt into a client request. Each update compares the original record, writes one string array at `outpost.ledger.<scope>` and checks the result. Normal game persistence still governs durability. Keep each register under 512 fields including metadata and the 24 KiB journal limit. Reserve unique hosts for single-use contracts. Never clear an old journal to retry.

Place `outpost.ledger.account` on each bank-enabled authority before any monetary request, including a direct player-to-player debit. It receives only the named native success and decline callbacks. Use an isolated host whose native bank account can actually receive and pay funds for escrow cases. The journal saves route, tag, host, original pin and nonce before submission. A pending request stays pending without a matching callback. Look up the original bank record before operator reconciliation. Neither timeout nor balance changes authorize another debit.

Bank success confirms the source debit and a queued credit. The recipient can receive that credit later. New transfers to a character require the original ID to resolve in the player directory. If the escrow balance has yet to arrive, wait and resume the same settlement. Keep the account in place until the recipient credit is confirmed. A missing credit after an accepted debit needs bank reconciliation. Never resend the original payment.

Resume using the original authority and the named operation. A release change blocks new work under the old obligation. Existing recovery paths retain recorded debt and physical claims. Keep the original binding ID, scope and supporting templates available until all obligations settle. A retirement preserves its exclusive claims. Retiring an entry does not transfer those claims to a fresh ID.

## Reviewed migration on the original host

M204, M271 and M404 can archive a settled journal and continue under the next approved revision without changing the owning object or scope. The calls below belong to the operator’s server-side migration handler. Never expose these controls on a player menu.

1. Pause new requests, settle all pending work and keep the original release available. Read the authority’s receipt and record its `revision`, `approvalRevision` and `pin`. The first number counts journal updates. The second counts approved versions of this extension.
2. Keep the same feature, owner binding, scope and exclusive target. Review the immediate successor with the original fingerprint and independent migration and rollback IDs. A full relic register needs the next approved revision even if its settings remain unchanged.
3. Apply the successor catalogue and matching object pins. On each original authority pass the signed entry ID, the authority, the observed journal revision and the operator’s reviewed migration ID to the relevant method. The server compares the stored predecessor pin to the signed handoff and verifies the revision increase of one. A fresh host without a prior journal needs no migration.
4. Confirm the new approval and increasing journal revision. The active receipt starts empty and links to the archived original. Retrieve the original with the matching `outpost_ledger_receipts` method, passing the entry ID, authority and original approval revision. Finish the rollout on every affected authority before advancing another approval.

| Case | Operator method | Archive reader | Required settlement |
| --- | --- | --- | --- |
| M204 | `outpost_ledger_custody.migrateSuite` | `archivedSuite` | The lease has ended and every former tenant has received their stored items. Confirm no pending rent or item movement. |
| M271 | `outpost_ledger_goods.migrateRelic` | `archivedRelic` | Finish the native deposit or publication and release any unused reservation. Keep the native credit balance intact. Each later reservation checks every archived draft ID. |
| M404 | `outpost_ledger_custody.migrateFreight` | `archivedFreight` | Finish the control-device sale or confirmed cancellation and verify the original recorded unload. Keep the hold tied to the same device. |

The server writes and rereads the full prior journal at `outpost.ledgerLog.<scope>.r<approvalRevision>` on that host before replacing its active record. An interrupted retry may reuse only an identical archive. A repeated completed request returns the current receipt. Conflicting data, a skipped approval or a missing archive stops the migration. Each host and scope can retain 16 archived revisions plus its current journal. At capacity preserve the records for operator review. There is no automatic eviction, cross-host restore or balance reset.

## Game boundaries

Call the corresponding guards before competing native sale, transfer, equipment, resource split, credit, contest, route and publication paths. A registered script does not automatically intercept an unrelated stock script. Protect escrow against direct opening, transfer, trade, deletion and packing while claims remain. Never run a parallel stock grant or duplicate a charged debit. Use direct inventory for player deposits and reserve physical capacity first.

A resumed movement checks its exact original source and destination. A confirmed native result can finish recording without issuing another item. Ambiguous destruction, device creation, unresolved bank transfers and conflicting Force balances stay held for operator review. Ship component installation destroys the loose item. Removal creates a new one. Guard launches and other edits until refit has committed or restoration is confirmed. A refused preflight leaves the patrol fit intact. Native calls across objects have no shared crash transaction.

Resolve the invitation at the real gate. Reconcile loan expiry and sensor capacity before login effects. Recheck the recipe before spending any ingredient, then account for the actual split or debit. Feed the original post-hit spear and prey death callbacks while the objects remain loaded. Record each enzyme session before consumption and seal the initialized egg later. Route the confirmed relic debit through the publication guard in place of the stock decrement. Resolve the accepted player quest before normal cleanup. Keep a pending crawler sale locked until its confirmed native result. Use the contest and transit servers for observed checkpoint and arrival events. A travel refund never moves the character.

## Optional radial counter

Use the game script `outpost.ledger.counter` only on an exclusive, persistent facility or a dedicated sealed card container. Provision the matching extension pins above. Also set the single string objvar `outpost.ledgerUse` to that same full extension entry ID. Reserve `SERVER_MENU42` and, for gallery sales and arch cancellations, `SERVER_MENU43`. Load the required inventory, establish ownership, secure the host against deletion and attach `outpost.ledger.account` for money before attaching the counter. The script closes ordinary container access, restricts moves to the exact recorded route and prevents transfer of the facility. A sealed or finished pack can follow stock transfer rules. An idle stage switch remains movable.

The counter offers the cases below. It records the actor, host, release, operation, chosen object, question and revision on the server. The client can accept or decline the matching native dialog. Reopening a different offer replaces the pending review. A stale choice causes no new debit or item movement. A refused or missing action requires the original object, its current pin and the latest receipt. Keep the direct guards described above for other native actions.

| Case | Placement | In-game action |
| --- | --- | --- |
| M005 | Stock a closed gallery with distinct eligible prints before attachment. Keep the artist account available. | Review the next serial and price. Confirm once and return to collect after bank acceptance. A separate retirement choice is available only to the buyer or artist while unpaid and clear. |
| M017 | Register the owner’s fixture group with `bindStage`. Use an independent approved binding for a reverse direction. | The registered owner confirms the approved switch direction. The result reports how many lamps remain suspended. |
| M033 | Place the original cards in the pack before attachment. Attach during manufacture while the original release is active. The attachment seals the pool. | Open from direct inventory. A resumed draw can deliver only its remaining cards. Surplus stock stays inaccessible. |
| M036 | Provide one protected display for the final museum slot. | Carry one eligible fossil in direct inventory. Confirm a permanent donation, then revisit to read personal credit. |
| M040 | Use one protected locker with a recorded curator per loan. Keep the locker reachable after a sale or provide the outside recovery integration. | Carry one matching relic. Confirm the duration, then revisit to recall. The exhibition renderer still calls `exhibitItem` and the outside desk routes to `recallExhibit`. |
| M072 | Put the counter on the hunter’s recovery vault. Combat must call `registerThrow`, then `preyDown` on the recorded death or `spearDestroyed` during actual destruction. | The hunter checks the result and can collect the original spear at its recorded condition after the kill. |
| M164 | Stage one approved arch inside the project. Keep its owner loaded and in the contributors’ guild. Reserve volume for up to 32 deposits. | Bring one whole eligible stack that fits the remaining total. The owner can cancel before completion. Each contributor can then reclaim one original stack per confirmation. Use `finishedArch` to display a completed project. |
| M204 | Use one bank-enabled locker by its approved suite. Wire the real door to `mayEnterSuite` and custody handlers to the storage actions. | Review the complete prepaid cost and term, then check payment to start the lease. The menu grants no direct teleport or access to container contents. |
| M404 | Use the signed factory itself as the dedicated freight hold for one crawler. Keep loading and control-device sales under their native owners. | Bring the active crawler to the factory. The confirmed owner can unload the original ore into direct inventory. This clears any pending buyer permission. A separate factory needs the service call through the hold. |
| M408 | Keep one guild team’s transponder at its protected station. A trusted race service must enroll the team, confirm each leg and authorize withdrawal. The solo contest cannot supply those team events. | After a confirmed leg, the next guild rider requests a handoff. The current rider confirms the named request while both are present. Only the latest request is shown. The owner collects the original transponder after a finish or authorized return. |

### Payment services

| Case | Placement | In-game action |
| --- | --- | --- |
| M187 | Use one protected bank vault per auction with space for the pearl. | The seller deposits the listed pearl. A bidder confirms the exact credit hold. Reopen after closing to settle the proceeds and collect the original. |
| M188 | Use one protected bank vault per steel order with room for incoming stacks. | Fund all units at the signed price. Each miner selects their own exact stack. The buyer can close the remainder and collect deliveries one at a time. |
| M190 | Reserve one bank-enabled exchange vault for two traders and both items. | Invite a trader beside the vault. Each trader chooses a bundle and approves the same proposal. Return here for separate pickups. |
| M198 | Use one isolated bank register per remittance. | Enter the recipient’s first name and bank amount. Verify the resolved character, fee and total debit. Use the same counter for the receipt. |
| M272 | Use one protected bank vault per published Chronicle and rifle. | The author funds the original edition. The recipient activates it, registers it here before finishing and returns with the completed holocron for payment and pickup. |
| M468 | Place a bank desk at the first signed port. Load the actual seat tokens and pin each one and the departure port. | Review the fares and pay once. Reopen to check progress or withdraw. The enrolled travel service must independently confirm boarding and landing. |

The counter does not install itself or modify stock templates. An independent bank transfer can remain unresolved across restart. Keep the original signed release, account and object available for reconciliation before withdrawal.

### Operating a payment counter

For these six services, set `outpost.ledgerUse` and `outpost.extensions.<scope>.entry` to the full signed extension ID. Set `outpost.extensions.<scope>.pin` to the extension fingerprint. Place `outpost.ledger.account` and `outpost.ledger.counter` on the same persistent non-creature host. Give the host a working native bank account and exclusive custody. Use one host per contract. Protect it against packing, deletion, direct removal and other spending scripts. Keep clients away from server variables and the cash balance. Reserve `SERVER_MENU42` for the counter. The six payment services use no second radial slot.

Choose the service on the host while standing nearby, in sight, in the same room and out of combat. Review the selected stock object IDs and whole credit amounts. Only a matching confirmation can submit a payment. Cancel or close a review before confirmation to leave it unsubmitted. A changed release, object, receipt or player can require a new review. The item picker reads direct inventory, with at most 50 eligible rows at once. Move extras into another container and reopen if necessary.

`outpostLedgerPayment` receives native selection and confirmation pages. The two bank callbacks match the original host, release pin, route, tag and nonce before advancing a receipt. A matching callback can settle the next obligation without the original player present. A pending debit blocks resubmission. Delayed account credit, a missing physical deposit or a full backpack can hold the next step. Reopen the same counter to resume. Do not clear the receipt or submit a second debit to resolve an unknown result.

* **Auction.** A rival must beat the funded bid. Closing uses the server calendar and excludes the deadline itself. The next settlement action or matching bank reply settles eligible holds. A timed closing job is unnecessary. The original seller can collect an unsold lot.
* **Steel.** The signed resource ID and exact units are part of the offer. Use the stock inventory split first if a stack is too large. Confirm the displayed total for the smaller stack. Up to 24 paid, uncollected deliveries can remain in the vault. Closing never returns the value of accepted fills.

  If an interruption occurs before the stack reaches the vault, only the original miner can resume delivery at the counter before closing. Either participant can choose **Withdraw the unreceived delivery** after the vault verifies the stack is absent and no payment or movement receipt exists. This releases the attempt without changing units or escrow. Reopen the order to continue or close it. If the vault took custody, use the recorded settlement instead. An unresolved vault inventory needs reconciliation.
* **Barter.** The inviter selects the first item and the amount they will pay. The named trader chooses their own return item. An invitation is temporary and transfers nothing. After the proposal is recorded, each party reopens and approves the same two items and credits. An edit clears both approvals. Either trader can cancel an unpaid offer while no payment is pending. After a definitive refusal only the payer can request another debit from the counter.
* **Remittance.** The player directory resolves the name before approval. Confirm both the name and network ID. The sender’s one debit includes the fee. A refused deposit returns the full amount and fee to the recorded sender. A queued recipient credit requires bank reconciliation if it never arrives.
* **Chronicle.** The author selects an original unactivated holocron with no stock rewards, a tradeable rifle and credits. The receipt binds the native publication ID, creator, title and task text. The server’s `outpost.ledgerPublication` mark reserves this edition for the original desk, including following a cancellation. Keep it out of another prize path. Wait for funding before trading the original. The recipient activates it normally and registers that exact datapad quest at the same desk before completing the tasks. Keep the finished holocron. The game resets counters during handoff, so the counter uses the recorded finisher on the returned original. A completed edition wins over a later cancellation. An unloaded or missing accepted edition requires review. The trusted direct API for separate publication services retains its original binding and completion checks.
* **Through ticket.** Store every physical `seats` token directly inside the desk. Apply the same scope entry and pin variables to each token and the actual first `ports` object beside the desk. Only the desk needs the counter selector and scripts. Confirm the ordered port IDs, individual fares and total debit. The travel service must consult `holdsSeat`, invoke `boardFlight` on the register only after validating the passenger, signed departure, token and revision, and submit the original boarding number and physical result to `resolveFlight`. A pending crossing blocks refund of that leg until arrival or refusal is confirmed. Only an arrival consumes the fare. A passenger can request cancellation at the desk. A remote service must authenticate that request before calling `cancelPassage` there. A ticket purchase never boards a ship, moves a player or confirms a landing.

For M005, pin each participating print to the same extension and attach `outpost.ledger.signature` to the print itself. This optional Examine attribute reads the immutable edition and the artist’s recorded character name only after confirmed payment. It leaves native crafter data intact. The gallery also offers the buyer a latest delivery receipt when no sale is pending. The counter refuses player hosts and hosts carrying `outpost.personal.guard`. Keep its radial slots separate from every other action on the same object.

## Personal and carried journals

Attach `outpost.ledger.journal` once to the listed persistent object. Set a separate string selector such as `outpost.ledgerJournal.M062` to the full signed entry ID for each enabled case, along with that entry’s scoped pins. Use only one entry per case on a given object. Keep counters separate. Reserve each listed `SERVER_MENU` number on that object. A slot already in use suppresses its option.

Open the item’s radial menu or your character’s own menu. Status reads show only the relevant receipt. Changes use the counter’s same server review and recheck the selected items and revision before acting. Reopen after an interruption or a changed offer. An unavailable owner, unloaded object or invalid pin can leave the action hidden.

| Case and slot | Attach to | Available interaction and remaining game integration |
| --- | --- | --- |
| M035 · 27 | Original invitation | Carry it directly and target a nearby guest to register them. To transfer an unused admission, target a new friend with both guests present. The current guest offers it and the recipient accepts. Only the pinned gate can use `admit` to authorize entry. |
| M062 · 28 | Wearer | Carry one distinct approved replacement per slot directly in inventory. Review the costume or finish an interrupted restoration. Use the service with explicit pieces for ambiguous templates and guard competing equipment changes. |
| M064 · 29 | Original robe | Pin the wardrobe separately. Call `lendRobe` from its authority on the robe. The wearer can return early. The listener limits movement and schedules expiry, renewing its check on load. Reconcile before login effects and require `mayWearRobe` for the actual slot and equipment effects. Keep space free for return. |
| M087 · 30 | Wearer | Read saved sensor demand. The equipment service still selects sensors, measures the repaired cell and checks each live effect. |
| M098 · 31 | Persistent production lot | Inspect the quantity and freshness of your own direct inventory portions at the lot. Record production and each split, then use `acceptsMilk` and `usedMilk` around actual crafting. |
| M124 · 32 | Donor | Stop an active channel or read the recorded result. Only a trusted active ability tick can transfer Force power. |
| M271 · 33 | Quest author | Release the named draft’s unused reservation or check this revision’s paid use count. Keep the deposit and publication guards on their native paths. |
| M430 · 34 | Pilot | Cancel an untouched reservation or inspect refit status. Installation and restoration after a component change still require the docked refit service. |

## Trading and hatching a registered egg

M134 accepts the stock `object/tangible/item/beast/bm_egg.iff` and the actual species template under `object/intangible/beast/`. Supply 12 enzyme templates and 12 numeric colors in native session order. Within each session the four roles are quality, stat, quality and skill. Supply zero when the native slot has no color and always for slot four. The distinct trait keys are a nonempty subset of `aggression`, `beastial_resilience`, `cunning`, `hunters_instinct`, `intelligence` and `survival`.

Install the reviewed `systems/beast/base_incubator.java`, `library/incubator.java`, `systems/beast/beast_egg.java` and `library/beast_lib.java` together with the ledger. Before the breeder starts, give the stock incubator its M134 entry and pin, and set its string `outpost.ledgerIncubation` to the same entry ID. Use one recipe at a time. The independent M133 session notes can share the station under their own scope. Keep ordinary station, house, skill and trade permissions.

1. The breeder installs the DNA and commits three sessions. Each capture records four real enzyme IDs before consumption. Confirmation requires the original sample, native session advance, consumed ingredients and exact station power change. A cancelled capture needs all four untouched enzymes, unchanged power and the unchanged session.
2. The station checks the resulting species and approved device before destroying the DNA. Its normal delayed callback initializes the physical egg. Only an untouched registered egg can resume lost initialization on reload. The breeder collects it after initialization. Release copies the complete receipt to this exact egg. The temporary station copy is removed only after the movement callback verifies that copy on the departing egg.
3. An ordinary permitted trade carries the receipt with the egg. The new Beast Master finishes the trade, puts the egg directly in their inventory, makes room in the datapad and selects **Hatch**. Only the original species device can be created. The server checks its native parent, ordered bonuses and hue, copies the lineage to it and then removes the shell. Mount and holopet conversions remain unavailable for registered eggs. The original station can be unloaded.

Keep the original entry active through all open batches. An unopened egg can accept the next signed revision on the same scope and owner only when its predecessor pin matches the approved migration. This changes the egg's host pin while preserving its original lineage, enzyme order and outcome. A skipped revision, retired entry, changed mapping or partial hatch needs operator review. Finish pending transfers and hatches before upgrading.

An active capture blocks automatic or owner-requested station cleanses. Reconcile missing or partial results against `outpost_ledger_receipts.lineage` on the current authority. A refused DNA removal can resume with the original intact sample. A consumed sample with no confirmed egg or a device allocation without an identified result must stay on hold. A retry with a known device can finish linking and shell removal. Never clear the station, hatch another egg or call the native allocator to retry an uncertain result.

## Exclusive records and game hooks

An approved extension authorizes the additional operation. Its parent keeps its own separate targets. A quote's stock ID, a guest switch's subject and a travel marker's origin do not supply the ledger authority. Confirm the actual host pins and all simultaneous claims during placement.

* Each bank authority serves a single contract or register. The gallery, lease locker and six payment counters each use their own dedicated host with both the account and counter scripts.
* For M190 show both exact items, quantities and credits from one offer revision. Resource stacks also bind the resource type ID. A split or replacement requires a new offer and two new confirmations. Older resource offers without a recorded type need fresh approval before settlement. Hold any already submitted debit for reconciliation. A confirmed physical pickup can finish recording even if the recipient has since used the item.
* For M098 read the current lot revision immediately after `acceptsMilk` succeeds. Its expiry check can record the change to sour. Retain that revision with the actual ingredient debit for `usedMilk`.
* For M430 the native compatibility check compares each new component to the ship’s currently free mass before any original is removed. A tight fit can be refused even when the final loadout would fit. Keep the original components installed on any preflight refusal.
* Give each suite room and each cargo control device one active authority. Seat tokens are unique and exclusive across schedules. Station endpoints and eligible resource type IDs can be shared. A race station owns one team's handoff record and holds one transponder.
* Only one authority may spend a given native collection slot for a given character. Use `depositRelic` in place of the stock single-item deposit when a confirmed deposit receipt is required. It calls `pgc_quests.addRelicToQuestBuilder` after checking the exact slot and tier. The first deposit adds the permanent point plus one spendable use. Later deposits add one use each. A partial count or unconfirmed physical debit prevents another attempt. Reopen the same receipt after a disconnect. Keep unrelated deposit paths out while this one is unresolved.
* The one-use publication method replaces the matching cost inside `library/pgc_quests.java`. Keep the native task and cost checks for all other slots. The same publication identifier must also guard the actual quest creation path so another activation cannot repeat a paid publication.
* In an occupied crawler sale, call `maySellCrawler` at the final commit point. A true result records the pending loaded sale. On the actual control-device result call `confirmCrawlerSale` or `cancelCrawlerSale` with the original revision. An empty hold requires no cargo settlement.
* `boardFlight` consumes the observed ticket revision. Retain its boarding number and confirm arrival or refusal with that same number via `resolveFlight`. Read `holdsSeat` for each seat token while the operator processes a withdrawal. Release and refund actions never guess whether a flight arrived.

## Native integration references

These anchors refer to the existing game script tree and document source behavior. Live verification on the approved galaxy remains pending.

| Source and lines | Behavior to preserve |
| --- | --- |
| `base_class.java` 7191–7406 | Direct containment, normal item movement, named equipment slots, available volume and slot checks. |
| `base_class.java` 8376–8380 | The Force setter updates a single character per call. Verify both observed pool changes. |
| `base_class.java` 18010–18025 and `terminal/terminal_city.java` 2285–2318 | Native bank requests take success and failure callbacks with a dictionary. The initiating terminal receives its result. |
| `ServerObject.cpp` 4839–4873, 5322–5336 and 6251–6261 | The bank callback reports the debit and the engine separately queues the destination credit. |
| `ScriptMethodsObjectInfo.cpp` 3776–3793 and `ScriptMethodsResource.cpp` 266–272 | The ordinary item counter and resource quantity use separate native fields. |
| `ShipObject_Components.cpp` 1615–1652 | The native compatibility gate checks mass available before installation. |
| `base_class.java` 25307–25342 | Installation consumes the loose component. Ordinary uninstall creates a new component at a specified target. |
| `library/pgc_quests.java` 316–352 and 1680–1732 | The native builder protects the first point and decrements actual relic counts. Only one publication path may charge each slot. |
| `base_class.java` 26613, 26706 and 26742 | Check the original player quest tasks, completion state and recipe flag while the quest remains available. |
| `player/player_saga_quest.java` 407–446, `quest/task/pgc/quest_holocron.java` 90–114 and `library/pgc_quests.java` 129–159, 1247–1261 and 1644–1686 | The native publication, activation, control device, counter reset and named finisher identify the original Chronicle. |
| `systems/beast/base_incubator.java` 711–740 and 1263–1271 | Capture after station and power checks, then confirm the native session advance after `updateSessionVariables` succeeds. |
| `systems/beast/beast_egg.java` 21–30, 68–130 and 251–286 | Handle delayed initialization and the existing hatch action. Guard both alternative conversions and pending dialogs. |
| `library/incubator.java` 1328, 1418–1432, 1609–1617 and 1685–1726 | Preserve session numbering, the station sample, creation order and native trait data. |
| `library/beast_lib.java` 1391–1477, 3255–3269 and 4128–4134 | Preserve the real device lookup, ordered bonuses and copied parent template. |
