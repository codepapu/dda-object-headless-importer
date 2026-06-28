# DDA Object Headless Importer

Liferay **custom element** client extension that imports Objects, picklists, folders, relationships, layouts, and related metadata into a Liferay DXP instance using the **Headless Object Admin REST API**.

Use it when site initializer or batch import is not enough — for example selective imports, environment sync, layout updates after relationships exist, or re-running import phases from a UI.

## Features

| Tab | What it does |
|-----|----------------|
| **Check & add** | Compare export JSON with the server; import only missing items |
| **Import everything** | Run all import phases in dependency order |
| **Remove** | Delete object folders and definitions from the server (cleanup) |
| **Activity log** | Step-by-step import results |

## Prerequisites

- Liferay DXP **7.4+** (2024.q1+ recommended)
- **Node.js 18+** and npm
- A Liferay **workspace** with client extension support (Gradle), or manual zip deploy
- Signed-in user with **Object Admin** permissions (Control Panel → Objects)

## Project structure

```
dda-object-headless-importer/
├── client-extension.yaml    # Liferay CE definition (custom element)
├── exports/                 # Export JSON — add your batches here
│   ├── list-type-batch/
│   ├── dda-batch/           # example batch folder (rename as needed)
│   └── ...
├── src/
│   ├── components/          # React UI
│   ├── data/                  # Catalog built from exports/**/*.json
│   ├── lib/                   # API client, sanitizers, matching
│   ├── services/              # Per-phase importers
│   └── types/
├── package.json
└── vite.config.ts
```

Export JSON is loaded at build time via `import.meta.glob('../../exports/**/*.json')`. Any subfolder under `exports/` becomes a **batch group** in the UI.

## Add your object exports

1. Export objects from Liferay: **Control Panel → Objects → Export** (or Data Migration Center).
2. Place JSON files under `exports/<your-batch-name>/`.
3. Supported file types in one batch folder:
   - `ListType_*.json` — picklists
   - `Object_Folder_*.json` — object folders
   - `Object_Definition_*.json` — object definitions (fields, layouts, relationships embedded in export)
4. Rebuild the client extension (see below).

Keep **external reference codes (ERCs)** stable across environments so imports match existing resources.

## Import phases (order matters)

Imports run in this order (dependencies top → bottom):

| # | Phase | Description |
|---|--------|-------------|
| 1 | Picklists | List type definitions and entries |
| 2 | Folders | Object folders |
| 3 | User fields | Custom fields on the system User object |
| 4 | Object definitions | Objects and custom fields (not relationship fields) |
| 5 | Relationships | Links between objects |
| 6 | Aggregation fields | Count/sum fields that depend on relationships |
| 7 | Object actions | Automated actions |
| 8 | Validation rules | Groovy/DDM validation rules |
| 9 | Layouts & views | Object layouts and views (run **after** relationships) |
| 10 | Publish | Publish draft object definitions |

**Note:** Relationship layout fields and relationship tabs only work if relationships exist before layouts are applied. The **layouts-views** phase is intended for that.

## Local development

```bash
cd dda-object-headless-importer
npm install
npm run dev
```

Open the Vite dev URL. For API calls to work against Liferay, use the extension deployed on the portal (dev server alone has no `Liferay.authToken`).

```bash
npm run typecheck   # TypeScript check
npm run build       # Output to build/vite/
```

## Build and deploy

### Option A — Liferay workspace (recommended)

Copy this folder into your workspace:

```
your-liferay-workspace/
└── client-extensions/
    └── dda-object-headless-importer/
```

From the workspace root:

```bash
# Install frontend deps first
cd client-extensions/dda-object-headless-importer && npm install && cd ../..

# Build CE zip (Gradle task name may vary by workspace)
./gradlew :client-extensions:dda-object-headless-importer:build
```

Copy the zip from `client-extensions/dda-object-headless-importer/dist/` to Liferay `deploy/`. Remove the zip from `deploy/` after processing to avoid redeploy loops.

### Option B — npm only

```bash
npm install
npm run build
```

Package `build/vite/`, `client-extension.yaml`, and generated config per your workspace’s client extension assembly rules.

## Using the extension

1. Deploy the zip to Liferay.
2. Add the **Liferay Object Headless Importer** widget to a page (or open from Applications menu).
3. Use **Check & add** to scan the server and import missing resources.
4. Or use **Import everything** with selected phases.
5. Review **Activity log** for errors; fix the **first error** before retrying.

## Permissions

The signed-in user needs access to:

- `/o/object-admin/v1.0/*` (Object Admin REST)
- `/o/headless-admin-list-type/v1.0/*` (picklists)

Deploy as a custom element on a page where the user is authenticated (uses `Liferay.authToken` and session cookies).

## Important rules

| Do | Don't |
|----|-------|
| Keep ERCs consistent across export files and environments | Randomly change field ERCs between imports |
| Run **relationships** before **layouts-views** | Expect layouts with relationship fields to import before relationships exist |
| Fix the **first ERROR** in the activity log | Ignore cascade failures after the first error |
| Remove zip from `deploy/` after processing | Leave zip in `deploy/` (redeploy loop) |

## Common issues

| Symptom | Likely cause | Fix |
|---------|----------------|-----|
| Layout missing relationship field | Layout saved before relationship existed | Re-run **layouts-views** phase after relationships |
| `403` on API calls | User lacks Object Admin permission | Use admin or grant REST scopes |
| Picklist import fails | Object fields reference missing list type | Run **picklists** phase first |
| `Already exists` / skipped | Resource ERC already on server | Expected for idempotent import; use **Check & add** |
| Groovy validation/action fails | Script Management disabled | Enable Script Management in System Settings |

## Relationship to site initializer

| Approach | Best for |
|----------|----------|
| **Site initializer** | First-time site bootstrap, declarative JSON in `site-initializer/` |
| **Batch engine** | Updating layouts or bulk upserts with `updateStrategy: UPDATE` |
| **This importer** | Selective sync, phased re-import, UI-driven deploy, layout fixes after relationships |

## License

Use and adapt for your Liferay project. Export JSON in `exports/` may contain project-specific object definitions — replace with your own exports.
