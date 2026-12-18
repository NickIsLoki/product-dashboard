# Changelog

## 1.0.1 — Dec 18, 2026
- Data tab: every Inventory unit (31k rows), materials in stock and listing lines, searchable, filterable and exportable.

## 1.0.0 — Dec 18, 2026
- First version: the Product Dashboard workbook as a hosted dashboard, built like Inventory Health (sign-in, Update data → GitHub → Vercel, Why? panels, SKU look-up, Changes loop).
- Tabs: Overview, Stages, Age, Channels, Materials, Listing Lines, Week over week, Changes.
- Update data reads the .xlsb/.xlsx workbook directly or its sheets as .csv; Salesforce API names or report labels.
- Week over week seeded once from the workbook's W over W sheet (weeks 17–35).
- Seeded with the May 11, 2026 workbook.
