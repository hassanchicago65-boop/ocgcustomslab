const CATEGORIES = new Set([
   "Trading Cards", "Coins", "Art & Paintings", "Ceramics & Pottery",
  "Vintage & Collectibles", "Home & Lifestyle", 
  "Clothing & Accessories", "Electronics",  "Food & Beverages", "Other" 
   
]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function response(body, status = 200, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(payload, { status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  }});
}

function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = origin === env.ALLOWED_ORIGIN ? origin : "null";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin"
  };
}

function authorized(request, env) {
  const expected = env.ADMIN_KEY;
  const supplied = request.headers.get("Authorization") || "";
  return Boolean(expected && supplied === `Bearer ${expected}`);
}

function rowToProduct(row) {
  let images = [];
  try { images = JSON.parse(row.images_json || "[]"); } catch {}
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    subtitle: row.subtitle || "",
    images,
    price: Number(row.price),
    shipping: Number(row.shipping || 0),
    stripeTaxCode: row.stripe_tax_code || "txcd_99999999",
    quantity: row.quantity == null ? null : Number(row.quantity),
    stripeUrl: row.stripe_url || "",
    paypalCartId: row.paypal_cart_id || "",
    paypal: row.paypal_url || "",
    
    status: row.status
  };
}

async function listProducts(env, publicOnly = false) {
  const query = publicOnly
    ? "SELECT * FROM products WHERE status IN ('For Sale', 'Sold Out') ORDER BY category, title"
    : "SELECT * FROM products ORDER BY updated_at DESC, title";
  const { results = [] } = await env.DB.prepare(query).all();
  return results.map(rowToProduct);
}

function makeId(title) {
  const slug = title.toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "item";
  return `${slug}-${crypto.randomUUID().slice(0, 8)}`;
}

function validProduct(input) {
  if (!input || typeof input !== "object") return "Product information is missing.";
  if (!CATEGORIES.has(input.category)) return "Choose a valid category.";
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 140) return "Enter an item title (up to 140 characters).";
  if (typeof input.subtitle !== "string" || input.subtitle.length > 2048) return "Description must be 2,048 characters or less.";
  if (!Array.isArray(input.images) || input.images.length < 1 || input.images.length > 5) return "Add 1 to 5 item photos.";
  if (!input.images.every(url => typeof url === "string" && url.startsWith("https://ocgcustomslab.com/"))) return "Item photos must use the OCG website image address.";
  if (!Number.isFinite(input.price) || input.price < 0 || input.price > 1000000) return "Enter a valid item price.";
  if (!Number.isFinite(input.shipping) || input.shipping < 0 || input.shipping > 100000) return "Enter a valid shipping fee.";
  if (input.stripeTaxCode != null && (typeof input.stripeTaxCode !== "string" || !/^txcd_[A-Za-z0-9_]+$/.test(input.stripeTaxCode.trim()) || input.stripeTaxCode.length > 32)) return "Enter a valid Stripe product tax code (for example, txcd_99999999).";
  if (input.quantity !== null && (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 1000000)) return "Enter a whole-number stock quantity.";
    if (typeof input.stripeUrl !== "string" || (input.stripeUrl && !input.stripeUrl.startsWith("https://buy.stripe.com/"))) return "Enter a valid Stripe payment link.";
   
  if (!["For Sale", "Sold Out", "Draft", "Archived"].includes(input.status)) return "Choose a valid listing status.";
  return "";
}

async function uploadImages(request, env, headers) {
  if (!authorized(request, env)) return response({ error: "Sign in with your admin key again." }, 401, headers);
  const form = await request.formData();
  const files = form.getAll("photos").filter(value => value instanceof File && value.size > 0);
  if (files.length < 1 || files.length > 5) return response({ error: "Choose between 1 and 5 photos." }, 400, headers);
  const urls = [];
  for (const file of files) {
    if (file.size > MAX_IMAGE_BYTES) return response({ error: "Each photo must be 8 MB or smaller." }, 400, headers);
    const mime = file.type.toLowerCase();
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" })[mime];
    if (!ext) return response({ error: "Use JPG, PNG, WebP, or AVIF photos." }, 400, headers);
    const key = `${crypto.randomUUID()}.${ext}`;
    await env.IMAGES.put(key, file.stream(), { httpMetadata: { contentType: mime, cacheControl: "public, max-age=31536000, immutable" } });
    urls.push(`https://ocgcustomslab.com/catalog-images/${key}`);
  }
  return response({ images: urls }, 201, headers);
}

async function saveProduct(request, env, headers, id = "") {
  if (!authorized(request, env)) return response({ error: "Sign in with your admin key again." }, 401, headers);
  let input;
  try { input = await request.json(); } catch { return response({ error: "Product form is not valid." }, 400, headers); }
  const issue = validProduct(input);
  if (issue) return response({ error: issue }, 400, headers);
  const productId = id || makeId(input.title);
 const paypalCartId = typeof input.paypalCartId === "string" ? input.paypalCartId.trim() : "";
  const paypalUrl = typeof input.paypal === "string" ? input.paypal.trim() : "";
  const values = [productId, input.category, input.title.trim(), input.subtitle.trim(), JSON.stringify(input.images), input.price, input.shipping, input.quantity, paypalCartId, paypalUrl, input.stripeUrl.trim(), (input.stripeTaxCode || "txcd_99999999").trim(), input.status]; 
  if (id) {
const result = await env.DB.prepare("UPDATE products SET category=?,title=?,subtitle=?,images_json=?,price=?,shipping=?,quantity=?,paypal_cart_id=?,paypal_url=?,stripe_url=?,stripe_tax_code=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .bind(...values.slice(1), id).run();
    if (!result.meta?.changes) return response({ error: "This listing could not be found." }, 404, headers);
  } else {
 await env.DB.prepare("INSERT INTO products (id,category,title,subtitle,images_json,price,shipping,quantity,paypal_cart_id,paypal_url,stripe_url,stripe_tax_code,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)") 
      .bind(...values).run();
  }
  const row = await env.DB.prepare("SELECT * FROM products WHERE id=?").bind(productId).first();
  return response({ product: rowToProduct(row) }, id ? 200 : 201, headers);
}

async function sendOfferAlert(env, offer) {
  const recipient = String(env.OFFER_ALERT_EMAIL || "").trim();
  if (!recipient || !env.EMAIL?.send) return false;

  const title = String(offer.title || "").replaceAll(String.fromCharCode(13), " ").replaceAll(String.fromCharCode(10), " ").trim();
  const amount = Number(offer.offerPrice).toFixed(2);
  const text = [
    "A buyer submitted an offer on OCG Marketplace.",
    "",
    "Item: " + title,
    "Listed price: $" + Number(offer.listedPrice).toFixed(2),
    "Offer: $" + amount,
    "Buyer: " + offer.buyerName,
    "Buyer email: " + (offer.buyerEmail || "(not provided)"),
    "Message: " + (offer.message || "(No message)"),
    "",
    "Review and accept or decline the offer:",
    "https://ocgcustomslab.com/admin.html"
  ].join("\n");

  try {
    await env.EMAIL.send({
      to: recipient,
      from: "offers@mail.ocgcustomslab.com",
     
      subject: "New offer: $" + amount + " for " + title,
      text
    });
    return true;
  } catch (error) {
    console.error("Offer email notification failed.", error);
    return false;
  }
}


async function submitContactMessage(request, env, headers) {
  if (request.headers.get("Origin") !== env.ALLOWED_ORIGIN) {
    return response({ error: "Messages must be sent from the OCG website." }, 403, headers);
  }
  let input;
  try { input = await request.json(); }
  catch { return response({ error: "Message information is invalid." }, 400, headers); }
  if (typeof input?.website === "string" && input.website.trim()) {
    return response({ submitted: true }, 201, headers);
  }
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  const message = typeof input?.message === "string" ? input.message.trim() : "";
  if (!name || name.length > 100 || !email || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      message.length < 3 || message.length > 2000) {
    return response({ error: "Enter your name, a valid email address, and a message up to 2,000 characters." }, 400, headers);
  }
  const recipient = String(env.OFFER_ALERT_EMAIL || "").trim();
  if (!recipient || !env.EMAIL?.send) {
    return response({ error: "Messaging is temporarily unavailable. Please email ocgcustomslab@gmail.com." }, 503, headers);
  }
  const safeName = name.replace(/[\r\n]+/g, " ");
  try {
    await env.EMAIL.send({
      to: recipient,
      from: "offers@mail.ocgcustomslab.com",
      subject: "Website message from " + safeName,
      text: [
        "A customer sent a message from the OCG Marketplace website chat.",
        "",
        "Name: " + safeName,
        "Email: " + email,
        "",
        "Message:",
        message,
        "",
        "Reply directly to the customer at: " + email
      ].join("\n")
    });
  } catch (error) {
    console.error("Website chat message email failed.", error);
    return response({ error: "Your message could not be delivered. Please email ocgcustomslab@gmail.com." }, 502, headers);
  }
  return response({ submitted: true }, 201, headers);
}

async function submitOffer(request, env, headers) {
  if (request.headers.get("Origin") !== env.ALLOWED_ORIGIN) {
    return response({ error: "Offer requests must be submitted from the OCG website." }, 403, headers);
  }

  let input;
  try { input = await request.json(); }
  catch { return response({ error: "Offer information is invalid." }, 400, headers); }
  if (typeof input?.website === "string" && input.website.trim()) {
    return response({ submitted: true }, 201, headers);
  }

  const productId = typeof input?.productId === "string" ? input.productId.trim() : "";
  const productTitle = typeof input?.productTitle === "string" ? input.productTitle.trim() : "";
  const buyerName = typeof input?.buyerName === "string" ? input.buyerName.trim() : "";
  const buyerEmail = typeof input?.buyerEmail === "string" ? input.buyerEmail.trim().toLowerCase() : "";
  const message = typeof input?.message === "string" ? input.message.trim() : "";
  const listedPrice = Number(input?.listedPrice);
  const offerPrice = Number(input?.offerPrice);
  if (!productId || productId.length > 140 || !productTitle || productTitle.length > 180 ||
      !buyerName || buyerName.length > 100 || !buyerEmail || buyerEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail) || message.length > 1000 || !Number.isFinite(listedPrice) ||
      !Number.isFinite(offerPrice) || offerPrice <= 0 || offerPrice >= listedPrice) {
    return response({ error: "Enter your name, a valid email address, and an offer below the listed price." }, 400, headers);
  }

  let title = productTitle;
  let currentPrice = listedPrice;
  const product = await env.DB.prepare(
    "SELECT title,price,status FROM products WHERE id=?"
  ).bind(productId).first();
  if (product) {
    if (product.status !== "For Sale") return response({ error: "This item is no longer available." }, 409, headers);
    title = product.title;
    currentPrice = Number(product.price);
    if (offerPrice >= currentPrice) {
      return response({ error: "Enter an offer below the current listed price." }, 400, headers);
    }
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const ipHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM offers WHERE ip_hash=? AND created_at >= datetime('now','-1 hour')"
  ).bind(ipHash).first();
  if (Number(recent?.total || 0) >= 10) {
    return response({ error: "Too many offers were submitted recently. Please try again later." }, 429, headers);
  }

  const offerId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO offers (id,product_id,product_title,listed_price,offer_price,buyer_name,buyer_email,message,ip_hash) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(offerId, productId, title, currentPrice, offerPrice, buyerName, buyerEmail, message, ipHash).run();
  const notificationSent = await sendOfferAlert(env, {
    title, listedPrice: currentPrice, offerPrice, buyerName, buyerEmail, message
  });
  return response({ submitted: true, offerId, notificationSent }, 201, headers);
}

async function listOffers(request, env, headers) {
  if (!authorized(request, env)) return response({ error: "Sign in with your admin key again." }, 401, headers);
  try {
    const { results = [] } = await env.DB.prepare(
      "SELECT id,product_id,product_title,listed_price,offer_price,buyer_name,buyer_email,message,status,created_at FROM offers ORDER BY created_at DESC LIMIT 300"
    ).all();
    return response({ offers: results }, 200, headers);
  } catch {
    return response({ error: "Offer requests are not ready. Apply the latest catalog database migration." }, 503, headers);
  }
}

async function updateOffer(request, env, headers, id) {
  if (!authorized(request, env)) return response({ error: "Sign in with your admin key again." }, 401, headers);
  let input;
  try { input = await request.json(); }
  catch { return response({ error: "Offer update is invalid." }, 400, headers); }
  if (!["Pending", "Contacted", "Accepted", "Declined", "Closed"].includes(input?.status)) {
    return response({ error: "Choose a valid offer status." }, 400, headers);
  }
  const offer = await env.DB.prepare(
    "SELECT id,product_title,offer_price,buyer_name,buyer_email,status FROM offers WHERE id=?"
  ).bind(id).first();
  if (!offer) return response({ error: "This offer could not be found." }, 404, headers);
  await env.DB.prepare("UPDATE offers SET status=? WHERE id=?").bind(input.status, id).run();
  let buyerNotified = false;
  if (input.status === "Accepted" && offer.status !== "Accepted" && offer.buyer_email && env.EMAIL?.send) {
    const checkoutLink = "https://ocgcustomslab.com/?offer=" + encodeURIComponent(id);
    try {
      await env.EMAIL.send({
        to: offer.buyer_email,
        from: "offers@mail.ocgcustomslab.com",
        subject: "Your OCG Marketplace offer was accepted",
        text: [
          "Hello " + offer.buyer_name + ",",
          "",
          "OCG Marketplace accepted your offer of $" + Number(offer.offer_price).toFixed(2) + " for:",
          offer.product_title,
          "",
          "To complete your purchase, open this secure checkout link:",
          checkoutLink,
          "",
          "Stripe will collect your shipping address and payment securely. Your item is not reserved until checkout is completed.",
          "",
          "Thank you,",
          "OCG Marketplace",
          "https://ocgcustomslab.com/"
        ].join("\n")
      });
      buyerNotified = true;
    } catch (error) {
      console.error("Accepted offer email notification failed.", error);
    }
  }
  return response({ updated: true, buyerNotified }, 200, headers);
}


async function getPublicOffer(id, env, headers) {
  const offer = await env.DB.prepare(
    "SELECT id,product_title,listed_price,offer_price,status FROM offers WHERE id=?"
  ).bind(id).first();
  if (!offer) return response({ error: "Offer not found. Open the saved offer link again." }, 404, headers);
  return response({ offer }, 200, headers);
}

async function checkoutAcceptedOffer(id, env, headers) {
  const secret = env.STRIPE_SECRET_KEY || env.STRIPE_SECRET;
  if (!secret) return response({ error: "Checkout is temporarily unavailable." }, 503, headers);
  const offer = await env.DB.prepare(
    "SELECT product_id,product_title,offer_price,status FROM offers WHERE id=?"
  ).bind(id).first();
  if (!offer) return response({ error: "Offer not found." }, 404, headers);
  if (offer.status !== "Accepted") return response({ error: "This offer has not been accepted yet." }, 409, headers);
  const product = await env.DB.prepare(
    "SELECT title,shipping,quantity,status,stripe_tax_code FROM products WHERE id=?"
  ).bind(offer.product_id).first();
  if (!product || product.status !== "For Sale") return response({ error: "This item is no longer available." }, 409, headers);
  if (product.quantity != null && Number(product.quantity) < 1) return response({ error: "This item is out of stock." }, 409, headers);

  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("success_url", `https://ocgcustomslab.com/?offer_paid=${encodeURIComponent(id)}`);
  form.set("cancel_url", `https://ocgcustomslab.com/?offer=${encodeURIComponent(id)}`);
  form.set("automatic_tax[enabled]", "true");
  form.set("shipping_address_collection[allowed_countries][0]", "US");
  form.set("line_items[0][price_data][currency]", "usd");
  form.set("line_items[0][price_data][unit_amount]", String(Math.round(Number(offer.offer_price) * 100)));
  form.set("line_items[0][price_data][product_data][name]", product.title);
  form.set("line_items[0][price_data][product_data][tax_code]", product.stripe_tax_code || "txcd_99999999");
  form.set("line_items[0][quantity]", "1");
  if (Number(product.shipping || 0) > 0) {
    form.set("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
    form.set("shipping_options[0][shipping_rate_data][fixed_amount][amount]", String(Math.round(Number(product.shipping) * 100)));
    form.set("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "usd");
    form.set("shipping_options[0][shipping_rate_data][display_name]", "Shipping");
  }
  form.set("metadata[offer_id]", id);

  const stripe = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form
  });
  const result = await stripe.json();
  if (!stripe.ok || !result.url) return response({ error: result.error?.message || "Stripe checkout could not start." }, 502, headers);
  return response({ url: result.url }, 200, headers);
}

async function createStripeCheckout(request, env, headers) {
  const secret = env.STRIPE_SECRET_KEY || env.STRIPE_SECRET;
  if (!secret) {
    return response({ error: "Worker secret STRIPE_SECRET_KEY is missing." }, 503, headers);
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return response({ error: "Cart data is invalid." }, 400, headers);
  }

  if (!Array.isArray(input.items) || input.items.length < 1) {
    return response({ error: "Your cart is empty." }, 400, headers);
  }

  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("success_url", "https://ocgcustomslab.com/?checkout=success");
  form.set("cancel_url", "https://ocgcustomslab.com/?checkout=cancelled");
  form.set("automatic_tax[enabled]", "true");
  form.set("shipping_address_collection[allowed_countries][0]", "US");

  let line = 0;

  for (const item of input.items) {
    if (
      typeof item.id !== "string" ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1
    ) {
      return response({ error: "Invalid item quantity." }, 400, headers);
    }

    const p = await env.DB.prepare(
      "SELECT id,title,price,shipping,quantity,status,stripe_tax_code FROM products WHERE id=?"
    ).bind(item.id).first();

    if (!p || p.status !== "For Sale") {
      return response({ error: "An item is no longer for sale." }, 409, headers);
    }

    if (p.quantity != null && item.quantity > Number(p.quantity)) {
      return response({
        error: `${p.title} has only ${p.quantity} in stock.`
      }, 409, headers);
    }

    const addLine = (name, cents, qty) => {
      form.set(`line_items[${line}][price_data][currency]`, "usd");
      form.set(`line_items[${line}][price_data][unit_amount]`, String(cents));
      form.set(`line_items[${line}][price_data][product_data][name]`, name);
      if (name === p.title) form.set(`line_items[${line}][price_data][product_data][tax_code]`, p.stripe_tax_code || "txcd_99999999");
      form.set(`line_items[${line}][quantity]`, String(qty));
      line++;
    };

    addLine(p.title, Math.round(Number(p.price) * 100), item.quantity);

    const shipping = Math.round(Number(p.shipping || 0) * 100);
    if (shipping > 0) addLine(p.title + " shipping", shipping, 1);
  }

  const stripe = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: form
  });

  const result = await stripe.json();

  if (!stripe.ok || !result.url) {
    return response({
      error: result.error?.message || "Stripe checkout could not start."
    }, 502, headers);
  }

  return response({ url: result.url }, 200, headers);
}

async function createNativePaymentIntent(request, env, headers) {
  const secret = env.STRIPE_SECRET_KEY || env.STRIPE_SECRET;
  const publishableKey = env.STRIPE_PUBLISHABLE_KEY;
  if (!secret) return response({ error: "Worker secret STRIPE_SECRET_KEY is missing." }, 503, headers);
  if (!publishableKey || !publishableKey.startsWith("pk_")) {
    return response({ error: "Worker variable STRIPE_PUBLISHABLE_KEY is missing or invalid." }, 503, headers);
  }

  let input;
  try { input = await request.json(); }
  catch { return response({ error: "Checkout information is invalid." }, 400, headers); }

  const address = input?.shippingAddress;
  const required = [address?.name, address?.email, address?.line1, address?.city, address?.state, address?.postalCode];
  if (!Array.isArray(input?.items) || input.items.length < 1 || input.items.length > 20 ||
      required.some(value => typeof value !== "string" || !value.trim()) ||
      !address.email.includes("@") || address.state.trim().length !== 2 ||
      String(address.country || "US").toUpperCase() !== "US") {
    return response({ error: "Enter a complete U.S. shipping address and check your cart." }, 400, headers);
  }

  const form = new URLSearchParams();
  form.set("currency", "usd");
  form.set("customer_details[address_source]", "shipping");
  form.set("customer_details[address][country]", "US");
  form.set("customer_details[address][line1]", address.line1.trim());
  if (address.line2?.trim()) form.set("customer_details[address][line2]", address.line2.trim());
  form.set("customer_details[address][city]", address.city.trim());
  form.set("customer_details[address][state]", address.state.trim().toUpperCase());
  form.set("customer_details[address][postal_code]", address.postalCode.trim());

  let baseShippingCents = 0;
  let totalQuantity = 0;
  let itemCount = 0;
  for (const item of input.items) {
    if (typeof item?.id !== "string" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      return response({ error: "A cart quantity is invalid." }, 400, headers);
    }
    const product = await env.DB.prepare(
      "SELECT id,title,category,price,shipping,quantity,status,stripe_tax_code FROM products WHERE id=?"
    ).bind(item.id).first();
    if (!product || product.status !== "For Sale") return response({ error: "An item is no longer for sale." }, 409, headers);
    if (product.quantity != null && item.quantity > Number(product.quantity)) {
      return response({ error: `${product.title} has only ${product.quantity} in stock.` }, 409, headers);
    }

    const index = itemCount++;
    const amount = Math.round(Number(product.price) * 100) * item.quantity;
    if (!Number.isSafeInteger(amount) || amount < 0) return response({ error: "An item price is invalid." }, 400, headers);
    form.set(`line_items[${index}][amount]`, String(amount));
    form.set(`line_items[${index}][reference]`, product.id);
    form.set(`line_items[${index}][tax_code]`, product.stripe_tax_code || "txcd_99999999");
    form.set(`line_items[${index}][tax_behavior]`, "exclusive");
    baseShippingCents = Math.max(baseShippingCents, Math.round(Number(product.shipping || 0) * 100));
    totalQuantity += item.quantity;
  }
  const shippingCents = baseShippingCents + Math.max(0, totalQuantity - 1) * 50;
  if (shippingCents > 0) {
    form.set("shipping_cost[amount]", String(shippingCents));
    form.set("shipping_cost[tax_code]", "txcd_92010001");
    form.set("shipping_cost[tax_behavior]", "exclusive");
  }

  const auth = `Basic ${btoa(`${secret}:`)}`;
  const calculationResponse = await fetch("https://api.stripe.com/v1/tax/calculations", {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: form
  });
  const calculation = await calculationResponse.json();
  if (!calculationResponse.ok || !Number.isSafeInteger(calculation.amount_total)) {
    return response({ error: calculation.error?.message || "Tax and order total could not be calculated." }, 502, headers);
  }

  const payment = new URLSearchParams();
  payment.set("amount", String(calculation.amount_total));
  payment.set("currency", "usd");
  payment.set("automatic_payment_methods[enabled]", "true");
  payment.set("description", "OCG Custom Slab order");
  payment.set("receipt_email", address.email.trim());
  payment.set("shipping[name]", address.name.trim());
  payment.set("shipping[address][country]", "US");
  payment.set("shipping[address][line1]", address.line1.trim());
  if (address.line2?.trim()) payment.set("shipping[address][line2]", address.line2.trim());
  payment.set("shipping[address][city]", address.city.trim());
  payment.set("shipping[address][state]", address.state.trim().toUpperCase());
  payment.set("shipping[address][postal_code]", address.postalCode.trim());
  payment.set("metadata[tax_calculation_id]", calculation.id);

  const intentResponse = await fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: payment
  });
  const intent = await intentResponse.json();
  if (!intentResponse.ok || !intent.client_secret) {
    return response({ error: intent.error?.message || "In-app payment could not be prepared." }, 502, headers);
  }
  return response({
    clientSecret: intent.client_secret,
    paymentIntentId: intent.id,
    publishableKey,
    amount: calculation.amount_total,
    tax: calculation.tax_amount_exclusive || 0
  }, 200, headers);
}

async function recordNativePayment(request, env, headers) {
  const secret = env.STRIPE_SECRET_KEY || env.STRIPE_SECRET;
  if (!secret) return response({ error: "Worker secret STRIPE_SECRET_KEY is missing." }, 503, headers);
  let input;
  try { input = await request.json(); }
  catch { return response({ error: "Payment confirmation is invalid." }, 400, headers); }
  if (typeof input?.paymentIntentId !== "string" || !/^pi_[A-Za-z0-9]+$/.test(input.paymentIntentId)) {
    return response({ error: "Payment reference is invalid." }, 400, headers);
  }
  const auth = `Basic ${btoa(`${secret}:`)}`;
  const intentResponse = await fetch(`https://api.stripe.com/v1/payment_intents/${input.paymentIntentId}`, {
    headers: { Authorization: auth }
  });
  const intent = await intentResponse.json();
  if (!intentResponse.ok) return response({ error: intent.error?.message || "Payment could not be verified." }, 502, headers);
  if (intent.status !== "succeeded") return response({ error: "Payment has not completed yet." }, 409, headers);
  const calculationId = intent.metadata?.tax_calculation_id;
  if (typeof calculationId !== "string" || !calculationId.startsWith("taxcalc_")) {
    return response({ error: "The tax record for this order could not be found." }, 409, headers);
  }

  const transaction = new URLSearchParams();
  transaction.set("calculation", calculationId);
  transaction.set("reference", intent.id);
  transaction.set("expand[]", "line_items");
  const recordResponse = await fetch("https://api.stripe.com/v1/tax/transactions/create_from_calculation", {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": `ocg-tax-${intent.id}`
    },
    body: transaction
  });
  const record = await recordResponse.json();
  if (!recordResponse.ok) return response({ error: record.error?.message || "The tax record is still processing." }, 502, headers);
  return response({ recorded: true, taxTransactionId: record.id }, 200, headers);
}


const AUTH_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS customer_auth_codes (email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS customer_sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS customer_accounts (email TEXT PRIMARY KEY, created_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_customer_sessions_email ON customer_sessions(email)"
];
let authSchemaReady;
async function ensureAuthSchema(env) {
  if (!authSchemaReady) authSchemaReady = (async () => {
    for (const sql of AUTH_SCHEMA) await env.DB.prepare(sql).run();
  })();
  try { await authSchemaReady; } catch (error) { authSchemaReady = null; throw error; }
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,"0")).join("");
}
function randomCode() {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return String(bytes[0] % 1000000).padStart(6,"0");
}
function authCookie(token, maxAge) {
  return "ocg_customer_session=" + token + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}
async function currentCustomer(request, env) {
  const cookies = request.headers.get("Cookie") || "";
  const match = cookies.match(/(?:^|;\s*)ocg_customer_session=([a-f0-9]{64})(?:;|$)/);
  if (!match) return null;
  const hash = await sha256Hex(match[1]);
  const row = await env.DB.prepare("SELECT email FROM customer_sessions WHERE token_hash=? AND expires_at>?").bind(hash, Date.now()).first();
  return row ? { email: row.email } : null;
}
async function requireSiteOrigin(request, env, headers) {
  if (request.headers.get("Origin") !== env.ALLOWED_ORIGIN) return response({error:"Please use the OCG website to continue."},403,headers);
  return null;
}
async function authRequestCode(request, env, headers) {
  const badOrigin=await requireSiteOrigin(request,env,headers); if(badOrigin)return badOrigin;
  let input; try{input=await request.json();}catch{return response({error:"Enter a valid email address."},400,headers);}
  const email=typeof input?.email==="string"?input.email.trim().toLowerCase():"";
  if(email.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return response({error:"Enter a valid email address."},400,headers);
  await ensureAuthSchema(env);
  const now=Date.now();
  const recent=await env.DB.prepare("SELECT created_at FROM customer_auth_codes WHERE email=?").bind(email).first();
  if(recent&&now-Number(recent.created_at)<60_000)return response({error:"Please wait a minute before requesting another code."},429,headers);
  const code=randomCode(), codeHash=await sha256Hex(email+":"+code);
  await env.DB.prepare("INSERT INTO customer_auth_codes(email,code_hash,expires_at,attempts,created_at) VALUES(?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,created_at=excluded.created_at")
    .bind(email,codeHash,now+10*60_000,now).run();
  if(!env.EMAIL?.send)return response({error:"Email verification is temporarily unavailable. Please try again later."},503,headers);
  try{
    await env.EMAIL.send({to:email,from:"offers@mail.ocgcustomslab.com",subject:"Your OCG sign-in code",text:"Your OCG Marketplace sign-in code is "+code+".\n\nIt expires in 10 minutes. OCG will never ask you to share this code. If you did not request it, you can ignore this email."});
  }catch(error){
    const reason=String(error?.message||error?.code||error||"Unknown email sending error");
    console.error("Customer sign-in email failed: "+JSON.stringify({name:String(error?.name||""),code:String(error?.code||""),message:reason}));
    try{await env.DB.prepare("DELETE FROM customer_auth_codes WHERE email=? AND code_hash=?").bind(email,codeHash).run();}catch(cleanupError){console.error("Failed to clear unsent sign-in code: "+String(cleanupError?.message||cleanupError));}
    return response({error:"We could not send your code. Please try again later."},502,headers);
  }
  return response({sent:true},200,headers);
}
async function sendCustomerSignupAlert(env,email){
  const recipient=String(env.OFFER_ALERT_EMAIL||"").trim();
  if(!recipient||!env.EMAIL?.send)return false;
  try{
    await env.EMAIL.send({
      to:recipient,
      from:"offers@mail.ocgcustomslab.com",
      subject:"New customer account on OCG Marketplace",
      text:[
        "A new customer verified their email and created an OCG Marketplace account.",
        "",
        "Customer email: "+email,
        "",
        "No order has been placed. The customer can sign in at:",
        "https://ocgcustomslab.com/account.html"
      ].join("\n")
    });
    return true;
  }catch(error){
    console.error("Customer account notification failed.",error);
    return false;
  }
}
async function authVerifyCode(request,env,headers){
  const badOrigin=await requireSiteOrigin(request,env,headers);if(badOrigin)return badOrigin;
  let input;try{input=await request.json();}catch{return response({error:"Enter the email and six-digit code."},400,headers);}
  const email=typeof input?.email==="string"?input.email.trim().toLowerCase():"";
  const code=typeof input?.code==="string"?input.code.trim():"";
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^\d{6}$/.test(code))return response({error:"Enter the email and six-digit code."},400,headers);
  await ensureAuthSchema(env);
  const row=await env.DB.prepare("SELECT code_hash,expires_at,attempts FROM customer_auth_codes WHERE email=?").bind(email).first();
  if(!row||Number(row.expires_at)<Date.now()||Number(row.attempts)>=5)return response({error:"That code expired or is no longer valid. Request a new code."},400,headers);
  const supplied=await sha256Hex(email+":"+code);
  if(supplied!==row.code_hash){
    await env.DB.prepare("UPDATE customer_auth_codes SET attempts=attempts+1 WHERE email=?").bind(email).run();
    return response({error:"That code doesn’t match. Check the email and try again."},400,headers);
  }
  const token=[...crypto.getRandomValues(new Uint8Array(32))].map(b=>b.toString(16).padStart(2,"0")).join("");
  const expires=Date.now()+30*24*60*60_000;
  const accountResults=await env.DB.batch([
    env.DB.prepare("DELETE FROM customer_auth_codes WHERE email=?").bind(email),
    env.DB.prepare("INSERT OR IGNORE INTO customer_accounts(email,created_at) VALUES(?,?)").bind(email,Date.now()),
    env.DB.prepare("INSERT INTO customer_sessions(token_hash,email,expires_at,created_at) VALUES(?,?,?,?)").bind(await sha256Hex(token),email,expires,Date.now())
  ]);
  if(Number(accountResults[1]?.meta?.changes||0)>0)await sendCustomerSignupAlert(env,email);
  return response({signedIn:true,email},200,{...headers,"Set-Cookie":authCookie(token,30*24*60*60)});
}
async function authMe(request,env,headers){
  await ensureAuthSchema(env);
  const customer=await currentCustomer(request,env);
  return customer?response({signedIn:true,email:customer.email},200,headers):response({signedIn:false},200,headers);
}
async function authLogout(request,env,headers){
  const badOrigin=await requireSiteOrigin(request,env,headers);if(badOrigin)return badOrigin;
  await ensureAuthSchema(env);
  const cookies=request.headers.get("Cookie")||"",match=cookies.match(/(?:^|;\s*)ocg_customer_session=([a-f0-9]{64})(?:;|$)/);
  if(match)await env.DB.prepare("DELETE FROM customer_sessions WHERE token_hash=?").bind(await sha256Hex(match[1])).run();
  return response({signedOut:true},200,{...headers,"Set-Cookie":authCookie("",0)});
}
async function authOffers(request,env,headers){
  await ensureAuthSchema(env);
  const customer=await currentCustomer(request,env);
  if(!customer)return response({error:"Please sign in to see your offers."},401,headers);
  const {results=[]}=await env.DB.prepare("SELECT id,product_title,listed_price,offer_price,status,created_at FROM offers WHERE lower(buyer_email)=? ORDER BY created_at DESC LIMIT 100").bind(customer.email).all();
  return response({offers:results},200,headers);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    if (url.pathname.startsWith("/catalog-images/")) {
      const key = decodeURIComponent(url.pathname.slice("/catalog-images/".length));
      if (!key || key.includes("/") || key.includes("..")) return new Response("Not found", { status: 404 });
      const object = await env.IMAGES.get(key);
      if (!object) return new Response("Not found", { status: 404 });
      const h = new Headers();
      object.writeHttpMetadata(h);
      h.set("Cache-Control", "public, max-age=31536000, immutable");
      h.set("ETag", object.httpEtag);
      return new Response(object.body, { headers: h });
    }

    if ((url.pathname === "/catalog.json" || url.pathname === "/catalog-api/catalog") && request.method === "GET") {
      try { return response(JSON.stringify(await listProducts(env, true)), 200, { ...headers, "Cache-Control": "public, max-age=30, stale-while-revalidate=120" }); }
      catch { return response({ error: "Catalog is not ready." }, 503, headers); }
    }

    if (url.pathname === "/catalog-api/images" && request.method === "POST") return uploadImages(request, env, headers);
    if (url.pathname === "/catalog-api/offers" && request.method === "POST") return submitOffer(request, env, headers);
    if (url.pathname === "/catalog-api/contact" && request.method === "POST") return submitContactMessage(request, env, headers);
    const publicOfferMatch = url.pathname.match(/^\/catalog-api\/offers\/([a-f0-9-]+)$/);
    if (publicOfferMatch && request.method === "GET") return getPublicOffer(publicOfferMatch[1], env, headers);
    const offerCheckoutMatch = url.pathname.match(/^\/catalog-api\/offers\/([a-f0-9-]+)\/checkout$/);
    if (offerCheckoutMatch && request.method === "POST") return checkoutAcceptedOffer(offerCheckoutMatch[1], env, headers);
    if (url.pathname === "/catalog-api/admin/offers" && request.method === "GET") return listOffers(request, env, headers);
    const offerMatch = url.pathname.match(/^\/catalog-api\/admin\/offers\/([a-f0-9-]+)$/);
    if (offerMatch && request.method === "PUT") return updateOffer(request, env, headers, offerMatch[1]);
    if (url.pathname === "/catalog-api/admin/products" && request.method === "GET") {
      if (!authorized(request, env)) return response({ error: "Sign in with your admin key again." }, 401, headers);
      try { return response({ products: await listProducts(env) }, 200, headers); }
      catch { return response({ error: "Catalog database is not ready." }, 503, headers); }
    }
    if (url.pathname === "/catalog-api/admin/products" && request.method === "POST") return saveProduct(request, env, headers);
    const editMatch = url.pathname.match(/^\/catalog-api\/admin\/products\/([a-z0-9-]+)$/);
    if (editMatch && request.method === "PUT") return saveProduct(request, env, headers, editMatch[1]);
    if (url.pathname === "/catalog-api/checkout/intent" && request.method === "POST") return createNativePaymentIntent(request, env, headers);
    if (url.pathname === "/catalog-api/checkout/complete" && request.method === "POST") return recordNativePayment(request, env, headers);
    if (url.pathname === "/catalog-api/checkout" && request.method === "POST") return createStripeCheckout(request, env, headers);
    if (url.pathname === "/catalog-api/auth/request-code" && request.method === "POST") return authRequestCode(request, env, headers);
    if (url.pathname === "/catalog-api/auth/verify-code" && request.method === "POST") return authVerifyCode(request, env, headers);
    if (url.pathname === "/catalog-api/auth/me" && request.method === "GET") return authMe(request, env, headers);
    if (url.pathname === "/catalog-api/auth/logout" && request.method === "POST") return authLogout(request, env, headers);
    if (url.pathname === "/catalog-api/auth/offers" && request.method === "GET") return authOffers(request, env, headers);
    return response({ error: "Not found." }, 404, headers);
  }
};
