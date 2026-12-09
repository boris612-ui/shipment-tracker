# Shipment tracker

A Shopify app page that shows the tracking status of every order and parcel, and flags parcels that need attention.
It runs entirely inside Shopify admin: the page calls the store's Admin API through Shopify App Bridge, so there is no server and no stored data.
This repository holds only the page code. It contains no keys or order data.

## Accounting tab

- Shipping cost and tax per parcel are typed in the Accounting tab and saved on the order in the metafield `shipment_tracker.costs` (JSON, keyed by tracking number).
- Monthly totals by ship month, for Israel (Subivi), TOpS, or everywhere.
- Invoice check: pick the Subivi Excel/CSV; it is read in the browser (SheetJS from cdn.sheetjs.com), never uploaded. Lines match parcels by tracking number, else order number. Shows matches, differences, lines not in Shopify, parcels billed twice, and Israel parcels missing from the invoice. Invoice amounts can be saved for parcels with no cost yet.
- Tests: `node --test test/*.test.js`
