# LabMap v5 — Multi-Workspace Browser-Only Visual Lab Manager

A 100% browser-only, zero-dependency HTML/CSS/JS app for mapping buildings, rooms, freezers, shelves, and primer boxes, ready for GitHub Pages.

## Key Features in v5
- **Never Overwrites Your Work**:
  - Create and switch between **multiple independent workspaces** (`+ New Workspace`).
  - Clicking a **JSON Preset**, clicking **Open Demo**, or using **⬆ Upload JSON** always opens in its **own workspace**—your existing workspaces are never touched.
  - Every destructive action (deleting a workspace, location, item, hotspot, or attachment) requires explicit confirmation.
- **Item Notes / Text & File Attachments**:
  - Every item (including Direct Item / Vial hotspots on your final photo) supports free-form **Notes / Text** and **multiple file attachments** (PDFs, images, `.txt`, `.csv`, `.ab1`, etc.).
  - Images and text files can be viewed directly in-app; any file can be downloaded, and all attachments are bundled inside portable `.json` exports.
- **Search Everything**:
  - Fast inverted prefix search across all workspaces covering **Area / Sub-location names**, **Item names**, **Custom Key-Value fields**, **Notes**, **Attachment filenames**, and **Hidden IP-like addresses**.
- **Direct HTML Preset Linking**:
  - Put your `.json` files in `data/` and add `<button class="preset-tab" type="button" data-json="data/your-file.json">My Map</button>` in `index.html`.
