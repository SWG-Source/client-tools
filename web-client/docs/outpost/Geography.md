# Geography, travel and planet opening

These optional server hooks apply to sixteen specific releases. They calculate geometry, inspect live conditions and record confirmed transitions. Mesh installation, client drawing, character movement, housing transactions and save migration still belong to their native services. Binding a policy alone has no game effect.

## Prepare a release

Use a separate signed feature entry for each policy. Bind the reviewed operation or a supported data-only declaration and supply one private configuration file. Keep object identities and operational inventories out of public mods. Review the complete current world, including neighbors, before authorizing a change.

The first line is **outpost-geography/1 feature binding scene**. Supply the M number including its M, the complete signed ID of the bound entry and the exact game scene. Terrain, world and atmosphere policies must use the bound world. A hive uses the instance scene.

Four policies support a data-only declaration. The declaration identifies reviewed data and authorizes no gameplay action on its own.

| Policy | Declaration fields | Scene in the policy header |
| --- | --- | --- |
| M463 vault and M477 ford | **world** only | Match the declaration's world exactly. The policy supplies the vault cells or the crossing bounds and mover templates. |
| M495 moon crossing | Identity only | Use the first surface pad's scene. The policy identifies the orbital sector and both pads. |
| M498 lift network | Identity only | Use the primary scene of a listed station. The policy identifies every station and permitted link. |

These vault and ford declarations need no terrain patch. The crossing and lift declarations need no home transit route. Changing the bound entry changes the signed identity. Reconcile pending transfers and saved records under the original entry before switching.

Use printable ASCII, one space between fields, one LF after every line and no comments. The limits are 96 KiB per entry, 4,096 rows and 2,048 bytes per row. Integers are decimal without a plus sign, leading zeros or negative zero. Network IDs are positive signed 64-bit decimal strings. A name is a lowercase letter followed by up to 63 lowercase letters, digits, underscores or hyphens. Scene names allow up to 63 characters total and omit hyphens. Digests are lowercase SHA-256 hex of the exact bytes.

Coordinates, dimensions and elevation are in centimetres within ±100,000,000. Dimensions are positive. Slopes are maximum rise per thousand horizontal units, from 0 to 100,000. Percent quantities are basis points from 0 to 10,000. Box bounds include the west and south edges. All indices start at zero. Below, a count row precedes that many following records. Tokens in angle brackets stand for fields and do not include the brackets in the file.

The server rechecks the active entry, the exact signed binding, its family and the policy digest. For a state change, run on the named object's authoritative script with its **outpost.extensions.<scope>.entry** and **.pin** set to the active feature entry ID and fingerprint. Persist the host and keep its state through migration. Each transition compares the previous sealed record, writes a single string array and reads it back. This is a local consistency check. The caller must hold admission or transfer barriers through durable storage and coordinate any other participating services.

## Build a terrain patch

M218, M466, M476, M478 and M496 begin with the same grid in this order.

~~~text
grid <west> <south> <pitch> <columns> <rows>
tiles <count>
tile <name> <column> <row> <width> <height>
heights <vertex elevations in order>
~~~

A grid has 1–64 cells on each axis and pitch up to 1,000,000. Supply 1–256 tiles and include every approved geometry resource exactly once. Each tile takes height plus one height rows with width plus one values per row. Supply rows south to north and elevations west to east. All tile seams share vertex heights. Every cell has one tile owner. A common southwest to northeast diagonal divides each cell. A passable cell has bit 16 and the east, north, west and south links use bits 1, 2, 4 and 8 respectively.

### City corridors and caravan roads · M218 and M466

~~~text
travelers <count>
traveler <class> <radius> <headroom> <grade>
blend <shoulder width>
points <count>
point <x> <y> <z>
orientations <count>
yaw <angles in degrees>
~~~

For M218 omit **blend** and the y coordinate. Use 2–64 waypoints and 1–64 distinct permitted yaws in ascending order from 0 to 359. Before committing a placement, call **protectCorridor** with a **Clearance** survey per yaw. Use row-major absolute ceiling heights and blocked cells including neighboring lots, obstructions and doors. A blocked or unknown direction prevents placement.

For M466 include **blend** and y. Omit both orientation lines. Use an initial point and three further controls for every cubic, up to 64 points total. Supply one complete clearance survey. **road** fits the widest and tallest of 1–32 approved travelers at their strictest slope. At most 512 chords may be required at one centimetre error. **verifyRoad** compares independently read visual and collision vertices, faces and navigation links to that graded surface.

### Rim passages and walls · M476 and M496

~~~text
grade <maximum>
passages <count>
pass <from column> <from row> <to column> <to row>
walls <count>
wall <column> <row>
~~~

Require 1–64 connections and zero or more distinct blocked cells. **terrain** produces the common lattice and links for M476. Read both native products and the active link map into **Installed** before calling **verifyTerrain**. Keep the previous release active when checks fail. M496 continues with parcel rows below.

### Trees and habitats · M478 and M480

M478 appends **canopy seed density radius spacing margin grade appearance**, then **details count** and one **lod names** line for the 1–16 distinct visual detail levels. Spacing must cover two radii. Use a native appearance path ending in apt, lod, msh or sat. **canopy** takes every reserved cell in row-major order. It evaluates the complete grid together. The cell containing the center owns each trunk. Use the same output across collision and every visual detail level. **verifyCanopy** compares complete installed **Trunk** records by tile, root appearance, position and radius. Include every installed tree even when culled from view.

M480 starts directly with **habitats count** and 1–64 **habitat name low peak high dry ideal wet** rows in ascending name order. The first triple is elevation in centimetres and the second is moisture in basis points. Each triple must strictly increase. Pass **habitat** a **HabitatSite** with the exact exterior position, active phase, positive source revision and measured moisture. Advance that revision whenever the source, phase or conditions change, even if a previous value returns. The highest combined membership owns the point. Ascending name breaks ties. The normalized weights sum to 10,000. An uncovered site has no replacement.

The stock server has no site moisture measurement. Operators who supply their own **HabitatProvider** can keep a threshold-only policy and call **verifyHabitat** during a publication hold. Its **current** method supplies the site before and after the four reads. Each **read** must return its own **HabitatReading** with the observed consumer, site, installed release seal, elevation, primary label and complete ordered label and weight arrays. An uncovered point, changed site or incomplete set of readings keeps the prior ecology in place.

#### Install an M480 survey marker

The optional marker lets a nearby player choose **Survey the local habitat**. The report combines a reviewed moisture value with current server observations at one point. Use the marker only where a permanent moisture survey or an explicitly authored world moisture map and four independent product inventories exist. Weather effects, water depth and resource density cannot establish moisture. The report makes no claim about the rest of the region, client shaders, decorative grass or how often creatures spawn. It changes no terrain, populations or resource pools.

1. Reserve a persistent exterior marker in a public **galaxy.world/1** region. The world must include its exact template in **objects** and the wildlife template in **spawns**. Record the marker's actual network ID and exterior coordinates before approval. Use a new dataset directory and increasing M480 revision whenever an observation, assignment, source or phase changes.
2. Prepare the five operator-owned tables below. Keep the independent provenance of each input with the review. Each deployed product owner must supply the primary habitat and full blend it has adopted. Reject records filled from the classifier as a substitute for installed assignments.
3. From the web client directory run the read-only command below. Supply the resolved world entry with **id**, **capability** and **values**, or the complete operations review containing it. Give **--policy** the LF-terminated M480 threshold file, **--tables** the dataset directory and **--revision** the intended extension revision.

```sh
node outpost/studio/habitat-survey.mjs --world "$world" --policy "$policy" --tables "$dataset" --revision "$revision"
```

The sole output is the final **survey** line. Append it once to the threshold file before release review. Rerunning with an existing line requires an exact match. The command checks the file set, region, thresholds and assignments. Approval and installed game observations remain separate steps. The five digests are in the order shown below.

```text
survey dataset count moistureSha256 materialSha256 vegetationSha256 spawnsSha256 resourcesSha256
```

The release review reads all five source tables from the supplied server data tree. Every marker must belong to just one active survey, and every survey must use its own directory. The compiler retains the file names, byte counts and digests in the signed input inventory. It rejects changed contents under the previous deployment's directory. Installed source verification checks those pins again. The in-game reader separately checks the compiled tables.

Use a dataset name beginning with a lowercase letter and containing up to 64 lowercase letters, digits, underscores or hyphens. Reserved device names are excluded. Place its directory under `sku.0/sys.server/compiled/game/datatables/outpost/habitat/`. Each file starts with the eight **site** columns. The four product files append **primary** and **blend**, then their remaining columns. The word **site** below stands for all eight columns.

| File | Required column order |
| --- | --- |
| moisture.tab | `station scene phase revision x_cm z_cm moisture_bp altitude_cm` |
| material.tab | site + `primary blend surface` |
| vegetation.tab | site + `primary blend radius_cm appearance` |
| spawns.tab | site + `primary blend radius_cm region mobile creature` |
| resources.tab | site + `primary blend resource minimum_bp maximum_bp` |

Use literal tabs, LF after every line including the last, and a second line of **s** for every column. Each field must contain 1–2,048 visible ASCII characters without spaces. Limit each file to 96 KiB and the same 1–64 stations in ascending numeric ID order. SHA-256 covers the complete canonical table. The server reconstructs those bytes from the installed string columns.

- **Site** uses positive signed 64-bit decimal marker IDs, exact scene and phase, and the extension revision. Use canonical decimal integers without padding. Each unique x and z pair must survive conversion to native metres and back to centimetres. Record the ground elevation in centimetres and approved moisture in 0–10,000 basis points.
- **Primary and blend** carry the winning label and comma-separated `label=weight` entries in threshold order, including every zero weight. Each axis rises linearly from zero at the low point to 10,000 at the peak and falls to zero at the high point. Round each axis down, multiply the two values per label, divide each product by the total and round down in basis points. Give the remaining basis points to the largest product, breaking ties by ascending label.
- **Material and vegetation** require the exact server surface template ending in `.iff` and the appearance path of the nearest loaded collidable plant. Ties use ascending appearance name. Both search radii are 1–6,400 cm, measured from the ground at the station. Keep each full radius inside the region, with the east and north edges excluded.
- **Spawns** requires the active spawnable region name, approved mobile template and stock creature name. A live, unowned wild creature of that kind must be inside the same region and radius. Pets and player characters do not qualify. Both observations must satisfy the server’s `ai_lib.isAnimal` classification. A matching name on another kind of NPC is insufficient.
- **Resources** uses the immediate resource class and inclusive lower and upper bounds from 1 to 10,000 basis points. The highest current concentration of a nondepleted pool in that class must be within the band. Equal concentrations use the lowest resource type ID.

Compile the tables through the normal server data build. Deploy all five `.iff` files under `datatables/outpost/habitat/<dataset>/` with the matching native reader, scripts and approved catalogue. Attach `outpost.world.geography_habitat` to the dedicated marker with **SERVER_MENU25** free. Set `outpost.geography.habitat` to the feature entry ID and `outpost.world.phase` to the active phase. Set `outpost.extensions.<scope>.entry` and `.pin` to that entry ID and fingerprint.

Hold publication until the complete set is installed. **surveyInstalled** checks enrollment and the five digests before offering the menu. Selecting it calls **inspectHabitat** to confirm ground elevation, surface, plant, wildlife and current resource concentration. The final read checks for drift, including changes to the selected animal and resource pool. A missing tile, native reader, plant, animal or matching deposit withholds the report. Retry a transient gap only after the site is active. For a changed installation, keep the current deployment closed and restore the prior approved catalogue, pins and complete file set together or review a new revision. Keep old directories immutable while any server uses them.

### Swimming at a ford · M477

Start directly with **water west south east north surface**, then **movers count** and 1–64 **mover objectTemplate enter leave** rows. Use the exact native object IFF template and a nonnegative leave depth below the enter depth. **water** compares the installed visual level with the native water table, bed and current swimming state. The movement adapter owns the requested transition.

For player feedback, attach **outpost.world.geography_ford** to the enrolled player. Set **outpost.geography.ford** to the reviewed feature ID and install both scope pins on that player. On native swimming entry and exit, **inspectFord** checks an outdoor crossing on foot in the selected scene, rectangle and template. The message gives the measured depth, the applicable entry or exit limit and any discrepancy. A pending state means the event arrived before the state confirmed it. The observer never switches animations or movement. Supply a separate measurement of the rendered waterline to **water** before requesting a change.

## Keep exits and layouts available

### Floodable archives · M463

~~~text
vault <building ID> <initial level>
rooms <count>
floor <cell> <height> <exit or room>
doors <count>
door <cell A> <cell B>
levels <count>
level <name> <waterline> <wading depth>
~~~

Provide every native cell in the building, 2–128 in total, including an exit and a room. A door names its two cells in ascending order. Use at least room count minus one doors and at most 256. Define 2–32 levels in increasing waterline order. Every exit stays dry. All rooms must open at the lowest level and every remaining open room must reach a dry exit at all levels.

Use **vaultLayer** to derive a proposal. Freeze arrivals and evacuate flooded rooms. Supply **stageFlood** and **settleFlood** with a controller-owned **VaultReader**. Each **read** returns a fresh **VaultReading** from the requested native product. Include the building ID, native room IDs in floor order, both endpoint IDs in door order, waterline, floors and depths in centimetres, room access and door states.

Hold the building's publication barrier across the operation. **stageFlood** compares the installed and staged products separately and records the intent. Wait for that record to become durable. Switch floor access, doors and water together. **settleFlood** reads the installation again. If interrupted, recover the complete old or new layer and persist the result before resuming admissions. Mixed states remain closed. The nested occupancy scan holds the change if it encounters an unknown object or would have to inspect more than 8,192 cells and objects.

To warn arrivals, attach **outpost.world.geography_vault** to the listed persistent building and each participating native cell. Set **outpost.geography.vault** to the feature entry ID and install both scope pins on each enrolled object. The cell forwards **OnReceivedItem** for a player to the owning building. **vaultArrival** rechecks the original host, player location and saved level. If an unsettled change closes the chamber on either side, or a settled record marks it closed, the player receives an evacuation warning. An absent record or a player who already left produces no warning. Silence gives no assurance of access. The building service retains control of entry and evacuation.

### Hive expeditions · M465

~~~text
hive <entry> <extraction>
rooms <count>
room <cell> <descriptor digest>
links <count>
link <cell A> <socket A> <profile> <facing A> <width> <height> <cell B> <socket B> <profile> <facing B> <width> <height>
~~~

Use 2–64 rooms and a connected set of at least room count minus one links, up to 256. Each room socket may appear once. The facing pairs are north and south, east and west, up and down, using their single lowercase initials. Profiles and dimensions must match.

Enroll a persistent **systems.instance.instance_manager** in the bound zone before starting a run. Install both scope pins and set **outpost.geography.hive** to the reviewed feature ID. Attach **outpost.world.geography_hive** to that manager. If it also carries **outpost.systems.return_watch**, both scripts must use the same reviewed instance ID and fingerprint through retirement.

1. At **beginSpawn**, **expedition** checks the native owner, start time, team-one roster, time limit, daily lockout and buildout. It saves the selected tree and original area. A manager reload calls **resumeExpedition** and may only recover that same selection.
2. The room loader must retain the original products and call **verifyExpedition** before admitting players. Supply actual descriptors by room name, up to 16 MiB total, and installed links in declared endpoint order using **cell.socket=cell.socket**. Hold admission on a missing or different selection. The companion never spawns rooms or controls admission.
3. At **cleanupSpawn**, **retireExpedition** checks the captured receipt, native closure markers and original buildout. If evacuation is still underway it returns false. The companion schedules one further check. An unresolved run keeps its saved layout. After a lost callback, reconcile the original run and use **endExpedition** from the trusted manager once the original area is empty. Retain the old products until the change is durable. Manager loss requires service reconciliation and an independent safe exit.

## Use the same clock across weather and markets

M482–M485 start with **clock region epochMs**. The region must exist on the bound atmosphere entry. Epoch is the agreed phase-zero UTC time in whole-second milliseconds from zero through 2,147,483,647,000. The server samples the live galaxy clock and the approved calendar. Keep phase zero consistent across all consumers.

- **M482** uses **storm phase inner outer peak lagMs tolerance**, then **track count** and 2–256 **knot offsetMs x z** rows. Bind a reachable weather phase and use a positive intensity, an outer radius greater than the nonnegative inner radius, and an acknowledgment budget of 1,000 through 2,147,483,647 ms. Offsets increase from zero to the approved day length and end at the original position. The server retains the last acknowledged **front** result for that player and connection. Clear it on join, reconnect or scene change. Apply only the returned conservative exposure. An unconfirmed result has **errorCm** equal to −1 and **withinBudget** false.
- **M483** uses **lake controllerId west south pitch width height level margin**, then **frozen count**, one **phases names** line, **shores count** and 1–32 **shore name x z** rows in ascending name order. Use 1–32 cells per side, positive pitch up to 1,000,000, and margin up to one pitch. Include at least one frozen and one thawed phase. Keep every shore outside the padded lake. **thawReturn** resolves a saved exterior position on the enrolled player. **verifySeason** compares the actual render surface and height, cell depths and ice mask at the controller. Hold the native region barrier through the complete occupant census and switch.
- **M484** uses **sun radius phase tilt**, **moon radius phase tilt periodMs**, then **ambient floor day**. Angles are thousandths of a degree. Use radii 1–89,999, phase 0–359,999 and tilt from −90,000 to 90,000. Use a positive whole-second lunar period up to 2,147,483,647,000 ms. Require a positive floor at or below daylight. **eclipse** returns the regional phase, light, unit vectors, coverage and ambient level.
- **M485** uses **market controllerId consumer**. Bind one actual service assigned an available phase. Ask **solarClock** on that single pinned persistent controller before each transaction. It records one high-water boundary per observed phase, preserves a stable opening key and suspends commerce on rollback. Recheck normal permissions and reconcile purchases in the native ledger. **marketSchedule** returns a read-only **Schedule** without a transaction key and cannot consume the opening event.

## Preserve land and return points

### Rebuild an occupied world · M496

After the grid and passage rows add **road accessName**, **parcels count** and one row per occupied lot.

~~~text
parcel <name> <house ID> <owner ID> <width> <height> <old column> <old row> <new column> <new row> <old door column> <old door row> <new door column> <new door row>
~~~

Use 1–256 retained homes per surveyed patch. This variant preserves building ID, owner, parcel name and size. Each exterior return must share its door cell immediately along a footprint edge. Another saved destination, subdivision, sale or replacement building requires a separately reviewed migration.

Before a transfer, an M496 station in the **old exterior doorway cell** can show the proposed new entrance. **proposedDoor** checks the signed owner against the live owner, original building and old footprint before offering the menu and again on selection. A missing house, ambiguous doorway or changed owner hides the proposal. The coordinates describe the approved plan only. Looking up the entrance creates no reservation or housing record.

Freeze property changes. Capture the complete authoritative **Occupancy** inventory for the old terrain and a stable native furnishing inventory for each house, including item identity and placement relative to the house. Supply actual inventory bytes up to 16 MiB per home. Pass the new **Installed** products and every wet, unsafe or unavailable cell to **rebuild**. Its reversible plan checks footprint conflicts and road access. It also repeats every protected route check after blocking all final house footprints and unavailable cells. Retain the old world, furnishings, save and mapping throughout the transfer.

On the original owner's character at the new entrance, **reserveReclaim** returns a stable key. Only a newly reserved key can begin a native home move. Checkpoint the reservation first. An interrupted move requires inspection of that same key and home in the housing ledger. Never spawn a replacement on retry. **confirmReclaim** requires the actual original structure with the same owner, matching inventory and new exterior return. Store the resulting acknowledgment before retiring old data.

### Moon and lift receipts · M495 and M498

An address contains **name scene layer markerId x y z radius**. Use a persistent exterior marker, approved ground elevation and positive radius. The game checks the player, marker, position, dry height and visibility. The native travel service retains control of cross-scene permissions.

M495 uses **sector orbitScene** followed by two **pad address** rows for distinct surfaces. Call **departMoon** once per accepted traveler while the approved pilot and packed ship are present. Observe the original pilot and hull with **observeOrbit**. On actual arrival, **settleMoon** checks the original packed hull and surveyed pad. If the hull is unavailable, preserve the pending receipt until the pilot and ship reconcile.

M498 uses **stations count** and 2–64 pairs of **station address** and **bounds west south east north**, followed by **lifts count** and 1–256 undirected **lift stationA stationB** links. Every stop needs a return link to another layer and scene. **address** resolves a position only within its named layer. **reserveLift** records the live starting station and chosen landing. **settleLift** checks the same serial at the approved destination or original station.

Before a crossing, persist each pending receipt with the original return point. Use **recoverMoon** or **recoverLift** after interruption. A missing record returns null. A pending reservation leaves the prior landing authoritative. A settled receipt supplies the confirmed landing for the native save service. Apply the same reservation key across all writes. The native service must handle admission, capacity, payment, transit, custody and recovery.

### Open a new planet · M500

~~~text
products <ground manifest digest> <orbit manifest digest> <save inventory digest>
origin <address>
orbit <scene> <x> <y> <z> <radius>
visits <count>
visit <address>
~~~

The origin, orbit and new ground need three distinct scenes. Give every world access point its own nonoverlapping beacon and visit in the required order. Use all 1–64 approved entries. **Mounted** takes actual loaded inventory bytes up to 16 MiB each. The native inventory format must include the effective release, hashes of installed assets and active save migration. Invalidate the snapshot on every mount change.

With settlement still closed, use **visit** on the enrolled observer at each crossing. Start at index zero at the independent origin. Proceed through the approved sector piloting an owned ship, visit all access points in order, reconnect at the last stop with a strictly later server login time, then return through the sector in the same ship and reach the original port. **survey** reads the saved progress for that observer. The observed count is the next index. A completed journey can be recovered on that original authority.

**admit** requires the completed journey for this release, current matching inventories and the prospective traveler at the original safe departure port. It grants no travel, account or settlement rights by itself. **fallback** keeps the independent port address available if the new products fail. Keep the rescue service and a copy of the last verified safe exit available across release withdrawal.

## Optional in-game entry points

A persistent exterior console can run **outpost.world.geography_station**. Reserve an unused SERVER_MENU40 slot. Install **outpost.geography.station** with the feature entry ID and both scope pins on that console. Each console selects one policy. The station checks actual proximity and rechecks the same menu offer on use. M482 and M484 require a console in the selected region. M483 and M485 require the exact surveyed controller. M495 and M498 use the enrolled departure marker. M500 requires a public bound world object and **outpost.world.phase** matching the active phase. It reports local conditions or shows surveyed destinations. It has no transport, payment or placement action.

### Take field measurements

Place the same station inside a reviewed grid cell. For M218, M466 and M476 the station compares the four server elevations around that cell with the signed surface. It locates the largest height difference and compares both triangular slopes with the approved maximum. Readings describe one square. They cannot establish clearance, collision, path connectivity or client rendering.

| Policy | Station location | What the player can inspect |
| --- | --- | --- |
| M218 | Inside the protected width of a corridor | **surveyCorridor** compares the local ground with the original profile and strictest traveler grade. |
| M466 | On the road or its blended shoulder | **surveyRoad** computes the planned graded surface at the four corners using the same curve as the builder. |
| M476 | Beside a passage or steep face | **surveyRim** flags a local grade mismatch, including a planned wall that became shallow. |
| M478 | On a planting tile | **surveyRoot** derives the initial seed candidate in the marker's cell. It measures the native bed and checks for water at that root. Spacing, trail masks and slope can still exclude it. |

An unavailable measurement calls for checking marker placement and the active patch. Repeat the complete native product checks before releasing a terrain change.

### Recover pending travel

Enroll a player with **outpost.world.return_tracker** and set **outpost.geography.moon** for M495 or **outpost.geography.lift** for M498 to its reviewed entry ID with both scope pins on the player. On login it reports the latest confirmed return when a crossing is still pending. It does not charge, create a ship, teleport anyone or overwrite the native character save. Keep an independent recovery route available during migration or any loss of authority.


## Measurements on a running planet

M218, M466, M476, M477, M478, M480, M483, M495, M496, M498 and M500 require the same native scene reader as the world directory. Install the matching Java declarations and rebuild before use. Read terrain and water from the loaded appearance at the exact location. A disabled height reader, inactive scene or unloaded tile cannot provide evidence. The reader distinguishes a valid zero elevation, a dry point and a missing measurement. Shore evacuation also requires a usable baked water map across the full clearance margin.

Ford depth is the distance from the stream bed to the water surface. A swimmer’s current height cannot change that depth. A tree site uses the ground at the trunk, even below sea level. Biome work still requires the separate habitat provider described above. Water height cannot stand in for soil moisture.

### Scope pins for recovery

Read the serviceActors section of the placement report. For M483 the login service must pin the returning character before calling thawReturn with the saved position. For M496 the housing service must pin the original owner before reserveReclaim or confirmReclaim. In each case copy both the entry ID and fingerprint in the approved scope. Keep the station script and survey menu on the console.

A thaw return is for a saved position on the frozen lake. Exclude the dry bank and clearance margin. Require the actual lake footprint, loaded submerged column, matching water level and a saved height within the traveler’s collision radius of the ice. If the column is unavailable, defer the return. An address on dry land follows normal login. The wider margin still applies when checking the transition barrier and choosing a clear shore.
