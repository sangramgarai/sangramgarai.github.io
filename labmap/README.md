# LabMap v3 — Simple, Browser-Only Visual Lab & Inventory Manager

A lightweight, 100% browser-only HTML/CSS/JS app for mapping buildings, rooms, freezers, shelves, and primer boxes, ready for GitHub Pages.

## How to Link Your Own JSON Files (Direct HTML Editing)
1. Place your exported `.json` files inside the `data/` folder (e.g. `data/building-a.json`, `data/primer-boxes.json`).
2. Open `index.html` and edit the `#presetTabs` section:
   ```html
   <div class="preset-tabs" id="presetTabs">
     <button class="preset-tab" type="button" data-json="data/building-a.json">Building A</button>
     <button class="preset-tab" type="button" data-json="data/primer-boxes.json">Primer Boxes</button>
   </div>
   ```
3. Push to GitHub Pages. Clicking any tab loads that JSON automatically, and the top **⬆ Upload JSON** button lets you load any local `.json` file anytime.

## Key Features
- **Choice of Hotspot Type**: In **Edit Map** mode, drag an area and choose **Sub-Location (Opens Next Image)** or **Direct Item / Vial (Opens Details)**—no extra photo required for final items like primer vials.
- **Hidden IP-Like Addresses**: Every node (`1`, `1.1`, `1.1.1`) and item (`1.1.1.1`) has a deterministic dotted address (toggle with **Addr: Hidden/Visible**).
- **Fast Search + Guided Forward/Back Routing**: Instant inverted prefix search across tens of thousands of items and custom key-value fields, with step-by-step **Forward → / ← Back** beacons.
