# FindMe — Mobile-Friendly, Browser-Only Visual Space & Inventory Finder

A 100% browser-only, zero-dependency HTML/CSS/JS app for visually mapping buildings, rooms, freezers, shelves, and boxes, ready for GitHub Pages.

## Key Features
- **Mobile-Friendly Responsive UI**: Dedicated **Map View / Items** tab switcher on mobile, bottom-sheet modals, touch-friendly hotspot drawing, and zero-zoom inputs.
- **Direct Excel (`.xlsx`) & CSV Import (Add-On)**:
  - Tap **📊 Excel** in any location (or **☰ Menu → Import Items from Excel / CSV**).
  - Top row headings automatically become **Keys**, and each row becomes an **Item**.
  - Choose which column is the **Title / Item Name** and set a custom **Item Type / Category** per Excel file (or map a Category column).
  - Always **adds on** to your existing items—never overwrites.
- **Multi-Workspace Safe**: Create multiple workspaces (`+ New`), upload ready JSONs into new workspaces without ever overwriting existing work, and no accidental workspace-delete buttons.
- **Choice of Hotspot Type**: Link an area to a **Sub-Location (next photo)** or a **Direct Item / Vial (opens details directly)** with Notes/Text and File Attachments.
- **Fast Global Search & Guided Routing**: Searches across all workspaces for **Areas / Sub-locations**, **Items**, **Key-Value fields**, **Notes**, **Attachment filenames**, and **Hidden IP-like addresses** (`1`, `1.1`, `1.1.1`) with **Forward → / ← Back** pulsing beacons.

## Linking Preset JSON Files on GitHub Pages
Drop your exported `.json` files into `data/` and add buttons in `index.html`:
```html
<button class="preset-tab" type="button" data-json="data/my-building.json">My Building</button>
```
