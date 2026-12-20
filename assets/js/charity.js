// assets/js/supplies.js
// Charity category items (works just like assets/js/items.js, but separate list + images folder)
//
// ID convention (recommended): "charity:<unique-item-id>"
// Example: "charity:embroidered-patch"
//
// Images folder (recommended): /assets/shop-charity/
//
// NOTE: If there are NO active items, the supplies page will hide itself (handled in supplies.html).

window.CHARITY_ITEMS = [
  // Example item (delete or edit as needed):
  /*
  {
    id: "charity:example-item",
    name: "Example Charity Item",

    // NEW: Sort Order (lower shows first)
    sortOrder: 10,

    // Single-price item
    price: 25, // dollars (item price, not shipping)

    // Per-order shipping & handling for this item (in cents).
    // Checkout logic will charge the HIGHEST shippingCents from all items in the cart, once per order.
    shippingCents: 550, // $5.50 shipping & handling

    // Thumbnail shown on the page
    image: "",

    // Optional: lightbox gallery images (full-size)
    images: [],

    sku: "SUP-001",

    // Inventory (optional)
    qtyTotal: 0, // 0 (or omit) = unlimited
    qtySold: 0,  // must be present; pages update this as people buy

    // Visibility + publish window (optional)
    active: true,
    publishStart: "", // ISO string or "" (optional)
    publishEnd: "",   // ISO string or "" (optional)

    // ===== reporting fields =====
    chair: { name: "Charity", email: "" }, // email managed via admin
    chairEmails: [],                         // emails come from KV/admin
    reportFrequency: "monthly",              // monthly/weekly/biweekly/daily (optional)
  }
  */
];

// -----------------------------------------------------------------------------
