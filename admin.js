(() => {
  const $ = id => document.getElementById(id);
  const state = { categories: [], products: [], session: null, selectedFiles: [], existingImages: [], galleryItems: [], variants: [] };
  const client = () => window.supabaseClient;
  let orderCurrentPage = 1;
  let orderSortKey = "size";
  let orderSortDirection = "asc";
  let profitTrendChart = null;
  let fulfillmentOrders = [];
  let fulfillmentSortKey = "order_date";
  let fulfillmentSortDirection = "desc";
  let activeFulfillmentOrder = null;
  let activeFulfillmentLines = [];
  let idleLogoutTimer = null;
  const IDLE_LOGOUT_MS = 30 * 60 * 1000;
  const ACCOUNT_STORAGE_KEY = "childStyleAdminAccounts";
  const money = n => `NT$ ${Number(n || 0).toLocaleString("en-US")}`;

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
    }[ch]));
  }
  function slugify(value) {
    const s = String(value || "").trim().toLowerCase()
      .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return s || `product-${Date.now()}`;
  }
  function setMessage(id, message, kind = "") {
    const el = $(id); el.textContent = message; el.className = `message ${kind}`.trim();
  }
  function globalMessage(message, kind = "") {
    const el = $("globalMessage"); el.textContent = message; el.style.color = kind === "error" ? "#b42318" : kind === "success" ? "#197347" : "";
    if (message) window.setTimeout(() => { if (el.textContent === message) el.textContent = ""; }, 6500);
  }
  function getSavedAccounts() {
    try { return JSON.parse(localStorage.getItem(ACCOUNT_STORAGE_KEY) || "[]").filter(x => typeof x === "string"); }
    catch { return []; }
  }
  function renderSavedAccounts() {
    const list = $("savedAccounts");
    if (!list) return;
    list.innerHTML = getSavedAccounts().map(email => `<option value="${escapeHtml(email)}"></option>`).join("");
  }
  function rememberAccount(email) {
    if (!$("rememberAccount").checked || !email) return;
    const accounts = getSavedAccounts().filter(x => x.toLowerCase() !== email.toLowerCase());
    accounts.unshift(email);
    localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(accounts.slice(0, 8)));
    renderSavedAccounts();
  }
  function clearIdleLogoutTimer() {
    if (idleLogoutTimer) window.clearTimeout(idleLogoutTimer);
    idleLogoutTimer = null;
  }
  function resetIdleLogoutTimer() {
    if (!state.session) return;
    clearIdleLogoutTimer();
    idleLogoutTimer = window.setTimeout(async () => {
      try { await client().auth.signOut(); } finally {
        state.session = null;
        showLogin();
        alert("已閒置 30 分鐘，為保護帳號安全，系統已自動登出。");
      }
    }, IDLE_LOGOUT_MS);
  }
  function switchAdminView(viewName) {
    if (viewName === "add-product") {
      document.querySelectorAll("[data-view-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.viewPanel === "products"));
      document.querySelectorAll("[data-admin-view]").forEach(button => button.classList.toggle("active", button.dataset.adminView === "add-product"));
      resetForm();
      openProductModal();
      return;
    }
    document.querySelectorAll("[data-view-panel]").forEach(panel => {
      panel.classList.toggle("active", panel.dataset.viewPanel === viewName);
    });
    document.querySelectorAll("[data-admin-view]").forEach(button => {
      button.classList.toggle("active", button.dataset.adminView === viewName);
    });
    if (viewName === "orders") loadSellerOrderStats();
    if (viewName === "fulfillment") loadFulfillmentOrders();
    if (viewName === "profit") loadProfitAnalytics();
  }
  function openProductModal() {
    $("productModal").hidden = false;
    document.body.classList.add("modal-open");
  }
  function closeProductModal() {
    $("productModal").hidden = true;
    document.body.classList.remove("modal-open");
  }
  function openCategoryModal() {
    $("categoryModal").hidden = false;
    $("newCategoryName").value = "";
    setMessage("categoryMessage", "");
    $("newCategoryName").focus();
  }
  function closeCategoryModal() {
    $("categoryModal").hidden = true;
  }
  function showAdmin(session) {
    state.session = session;
    $("loginPanel").hidden = true;
    $("adminPanel").hidden = false;
    $("logoutBtn").hidden = false;
    $("signedInEmail").textContent = session.user.email || "已登入";
    $("password").value = "";
    switchAdminView("products");
    resetIdleLogoutTimer();
    loadEverything();
  }
  function showLogin() {
    state.session = null;
    $("loginPanel").hidden = false;
    $("adminPanel").hidden = true;
    $("logoutBtn").hidden = true;
    $("signedInEmail").textContent = "";
    clearIdleLogoutTimer();
    $("password").value = "";
  }
  async function verifyAdmin(session) {
    const { data, error } = await client().from("user_roles")
      .select("role").eq("user_id", session.user.id).maybeSingle();
    if (error) throw error;
    if (!data || data.role !== "admin") {
      await client().auth.signOut();
      throw new Error("這個帳號沒有 admin 權限。請確認 Supabase 的 user_roles 資料表已將此使用者設為 admin。");
    }
    return true;
  }
  async function handleLogin(event) {
    event.preventDefault();
    setMessage("loginMessage", "正在登入…");
    const email = $("email").value.trim();
    const password = $("password").value;
    try {
      if (!client()) throw new Error("Supabase 設定未載入，請確認 supabase-config.js 和 supabase-client.js。");
      const { data, error } = await client().auth.signInWithPassword({ email, password });
      if (error) throw error;
      await verifyAdmin(data.session);
      rememberAccount(email);
      setMessage("loginMessage", "");
      showAdmin(data.session);
    } catch (error) {
      setMessage("loginMessage", error.message || "登入失敗。", "error");
    }
  }
  async function handleLogout() {
    if (!confirm("確定要登出管理後台嗎？")) return;
    const { error } = await client().auth.signOut();
    if (error) globalMessage(error.message, "error");
    showLogin();
  }
  async function loadEverything() {
    await Promise.all([loadCategories(), loadProducts()]);
    loadSellerOrderStats();
  }
  async function loadCategories() {
    const { data, error } = await client().from("categories")
      .select("id,name,slug,description,sort_order,is_active")
      .order("sort_order", { ascending: true }).order("name", { ascending: true });
    if (error) { globalMessage("載入分類失敗：" + error.message, "error"); return; }
    state.categories = data || [];
    const current = $("categorySelect").value;
    $("categorySelect").innerHTML = `<option value="">請選擇分類</option>` + state.categories
      .filter(c => c.is_active)
      .map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("");
    if (current) $("categorySelect").value = current;

  }
  async function loadProducts() {
    let { data, error } = await client().from("products")
      .select("id,category_id,name,slug,short_description,description,price,compare_at_price,external_purchase_url,status,is_new,is_bestseller,is_on_sale,sort_order,published_at,created_at,categories(name),product_images(id,image_url,is_primary,sort_order,image_type),product_variants(id,size,color,stock_quantity,is_active,sort_order)")
      .order("created_at", { ascending: false });
    if (error) {
      // Fallback for databases that have not added is_on_sale yet.
      ({ data, error } = await client().from("products")
        .select("id,category_id,name,slug,short_description,description,price,compare_at_price,external_purchase_url,status,is_new,is_bestseller,sort_order,published_at,created_at,categories(name),product_images(id,image_url,is_primary,sort_order,image_type),product_variants(id,size,color,stock_quantity,is_active,sort_order)")
        .order("created_at", { ascending: false }));
    }
    if (error) { globalMessage("載入商品失敗：" + error.message, "error"); return; }
    state.products = data || [];
    renderProducts();
    $("totalCount").textContent = state.products.length;
    $("publishedCount").textContent = state.products.filter(p => p.status === "published").length;
    $("draftCount").textContent = state.products.filter(p => p.status === "draft").length;
  }
  function renderProducts() {
    const term = $("productSearch").value.trim().toLowerCase();
    const filter = $("statusFilter").value;
    const list = state.products.filter(p =>
      (filter === "all" || p.status === filter) &&
      `${p.name} ${p.slug || ""} ${p.categories?.name || ""}`.toLowerCase().includes(term)
    );
    $("productList").innerHTML = list.length ? list.map(p => {
      const imgs = (p.product_images || []).slice().sort((a,b) => Number(b.is_primary)-Number(a.is_primary) || a.sort_order-b.sort_order);
      const image = imgs[0]?.image_url;
      return `<article class="product-row">
        <div class="product-thumb">${image ? `<img src="${escapeHtml(image)}" alt="">` : "Child Style"}</div>
        <div><h3>${escapeHtml(p.name)}</h3><div class="product-meta"><span>${escapeHtml(p.categories?.name || "未分類")}</span><span>${money(p.price)}</span><span>${p.is_new ? "新品" : ""}${p.is_bestseller ? " · 熱銷" : ""}</span></div></div>
        <span class="status ${escapeHtml(p.status)}">${p.status === "published" ? "已上架" : p.status === "draft" ? "草稿" : "封存"}</span>
        ${p.is_on_sale === false ? `<span class="status soldout">已售完</span>` : ""}
        <div class="row-actions"><button type="button" data-edit-product="${escapeHtml(p.id)}">編輯</button><button type="button" data-toggle-publish="${escapeHtml(p.id)}">${p.status === "published" ? "轉草稿" : "上架"}</button><button type="button" data-toggle-sale="${escapeHtml(p.id)}">${p.is_on_sale === false ? "恢復開賣" : "設為售完"}</button></div>
      </article>`;
    }).join("") : `<p class="hint">找不到商品。可以先新增一個分類，再新增商品。</p>`;
  }
  async function createCategory(event) {
    event.preventDefault();
    const name = $("newCategoryName").value.trim();
    if (!name) { alert("請輸入分類名稱。"); return; }
    const button = $("categoryForm").querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { data, error } = await client().from("categories").insert({
        name, slug: slugify(name), description: "", sort_order: state.categories.length, is_active: true
      }).select("id").single();
      if (error) throw error;
      await loadCategories();
      if (data?.id) $("categorySelect").value = data.id;
      $("categoryForm").reset();
      closeCategoryModal();
      alert("新增成功：商品分類已建立。");
    } catch (error) {
      alert("新增失敗：" + (error.message || "請稍後再試。"));
    } finally {
      button.disabled = false;
    }
  }
  async function toggleCategory(button) {
    const id = button.dataset.toggleCategory;
    const isActive = button.dataset.active === "true";
    const { error } = await client().from("categories").update({ is_active: !isActive }).eq("id", id);
    if (error) { globalMessage("更新分類失敗：" + error.message, "error"); return; }
    await loadCategories();
  }
  function variantRow(size = "", color = "", note = "") {
    const row = document.createElement("div");
    row.className = "variant-row";
    row.innerHTML = `
      <input class="variant-size" maxlength="40" placeholder="例如 120 / S" value="${escapeHtml(size)}" aria-label="尺寸">
      <input class="variant-color" maxlength="40" placeholder="例如 黑色 / 米白" value="${escapeHtml(color)}" aria-label="顏色">
      <button type="button" class="variant-remove" aria-label="移除此規格" title="移除此規格">×</button>`;
    $("variantRows").appendChild(row);
  }
  function readVariantRows() {
    return Array.from($("variantRows").querySelectorAll(".variant-row")).map(row => ({
      size: row.querySelector(".variant-size").value.trim(),
      color: row.querySelector(".variant-color").value.trim(),
      note: ""
    })).filter(v => v.size || v.color);
  }
  function renderVariantRows(items = []) {
    $("variantRows").innerHTML = "";
    (items.length ? items : [{size:"",color:"",note:""}]).forEach(v => variantRow(v.size || "", v.color || "", v.note || ""));
  }
  function resetForm() {
    $("productForm").reset();
    $("productId").value = "";
    $("productSlug").value = "";
    $("sortOrder").value = "0";
    $("editorTitle").textContent = "新增商品";
    $("saveProductBtn").textContent = "儲存商品";
    $("galleryPreview").innerHTML = "<span>尚未選擇商品照片</span>";
    $("productImages").value = "";
    state.selectedFiles = [];
    state.existingImages = [];
    state.galleryItems = [];
    renderVariantRows([]);
    setMessage("formMessage", "");
  }
  function fillForm(id) {
    const p = state.products.find(item => String(item.id) === String(id));
    if (!p) return;
    $("productId").value = p.id;
    $("productName").value = p.name || "";
    $("categorySelect").value = p.category_id || "";
    $("productPrice").value = p.price ?? "";
    $("comparePrice").value = p.compare_at_price ?? "";
    $("productSlug").value = p.slug || "";
    $("shortDescription").value = p.short_description || "";
    $("description").value = p.description || "";
    $("purchaseUrl").value = p.external_purchase_url || "";
    $("productStatus").value = p.status || "draft";
    $("sortOrder").value = p.sort_order ?? 0;
    $("isNew").checked = !!p.is_new;
    $("isBestseller").checked = !!p.is_bestseller;
    $("isOnSale").checked = p.is_on_sale !== false;
    renderVariantRows((p.product_variants || []).filter(v => v.is_active !== false).sort((a,b) => Number(a.sort_order||0)-Number(b.sort_order||0)).map(v => ({size:v.size,color:v.color,note:""})));
    const imgs = (p.product_images || []).slice().sort((a,b) => Number(b.is_primary)-Number(a.is_primary) || a.sort_order-b.sort_order);
    state.existingImages = imgs.map(im => ({...im}));
    state.selectedFiles = [];
    state.galleryItems = state.existingImages.map(im => ({kind:"existing", id:im.id, url:im.image_url, image:im}));
    $("productImages").value = "";
    renderGalleryPreview();
    $("editorTitle").textContent = "編輯商品";
    $("saveProductBtn").textContent = "儲存修改";
    setMessage("formMessage", "已載入商品，可直接修改。", "success");
    openProductModal();
  }
  async function uploadImage(file, productId, prefix = "gallery") {
    if (!file) return "";
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) throw new Error("圖片格式僅支援 JPG、PNG、WebP。");
    if (file.size > 5 * 1024 * 1024) throw new Error("每張圖片大小不可超過 5MB。");
    const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
    const path = `${productId}/${prefix}-${Date.now()}-${crypto.randomUUID()}.${ext}`;
    const { error } = await client().storage.from("product-images").upload(path, file, { cacheControl: "3600", upsert: false, contentType: file.type });
    if (error) throw new Error("圖片上傳失敗：" + error.message);
    return client().storage.from("product-images").getPublicUrl(path).data.publicUrl;
  }
  async function saveProduct(event) {
    event.preventDefault();
    const name = $("productName").value.trim();
    const categoryId = $("categorySelect").value;
    const price = Number($("productPrice").value);
    if (!name || !categoryId || !Number.isFinite(price) || price < 0) {
      setMessage("formMessage", "請填寫商品名稱、分類與有效售價。", "error");
      alert("儲存失敗：請填寫商品名稱、分類與有效售價。");
      return;
    }
    const id = $("productId").value;
    const slug = slugify($("productSlug").value || name);
    const status = $("productStatus").value;
    const payload = {
      name, category_id: categoryId, slug,
      short_description: $("shortDescription").value.trim(),
      description: $("description").value.trim(),
      price,
      compare_at_price: $("comparePrice").value === "" ? null : Number($("comparePrice").value),
      external_purchase_url: $("purchaseUrl").value.trim() || null,
      status, is_new: $("isNew").checked, is_bestseller: $("isBestseller").checked,
      is_on_sale: $("isOnSale").checked,
      sort_order: Number($("sortOrder").value || 0),
      published_at: status === "published" ? new Date().toISOString() : null
    };
    const button = $("saveProductBtn");
    button.disabled = true; button.textContent = "儲存中…";
    setMessage("formMessage", "正在儲存商品…");
    try {
      let productId = id;
      if (id) {
        const { error } = await client().from("products").update(payload).eq("id", id);
        if (error) throw error;
      } else {
        const { data, error } = await client().from("products").insert(payload).select("id").single();
        if (error) throw error;
        productId = data.id;
      }

      // Save the product's size/color combinations. These are display specifications, not checkout selections.
      const variantItems = readVariantRows();
      const { error: variantDeleteError } = await client().from("product_variants").delete().eq("product_id", productId);
      if (variantDeleteError) throw variantDeleteError;
      if (variantItems.length) {
        const variantPayload = variantItems.map((v, index) => ({
          product_id: productId,
          sku: `${slug}-${String(productId).replace(/-/g,"").slice(0,8)}-${index + 1}`,
          size: v.size || null,
          color: v.color || null,
          stock_quantity: 0,
          is_active: true,
          sort_order: index
        }));
        const { error: variantInsertError } = await client().from("product_variants").insert(variantPayload);
        if (variantInsertError) throw variantInsertError;
      }

      // Persist the ordered gallery: retain existing rows, add newly uploaded files, and update sort order.
      const orderedItems = state.galleryItems.slice();
      const existingIds = orderedItems.filter(x => x.kind === "existing").map(x => x.id);
      const removed = state.existingImages.filter(im => !existingIds.includes(im.id));
      for (const im of removed) {
        const { error } = await client().from("product_images").delete().eq("id", im.id).eq("product_id", productId);
        if (error) throw error;
      }
      const finalRows = [];
      for (const item of orderedItems) {
        if (item.kind === "existing") {
          finalRows.push({ id:item.id, image_url:item.url, image_type:item.image?.image_type || "gallery" });
        } else if (item.kind === "new") {
          const imageUrl = await uploadImage(item.file, productId, "gallery");
          const { data, error } = await client().from("product_images").insert({
            product_id: productId, image_url: imageUrl, alt_text: `${name} 商品照片`,
            is_primary: false, sort_order: finalRows.length, image_type: "gallery"
          }).select("id").single();
          if (error) throw error;
          finalRows.push({ id:data.id, image_url:imageUrl, image_type:"gallery" });
        }
      }
      for (let i = 0; i < finalRows.length; i++) {
        const { error } = await client().from("product_images").update({
          sort_order:i, is_primary:i===0
        }).eq("id", finalRows[i].id).eq("product_id", productId);
        if (error) throw error;
      }
      const successText = id ? "商品修改成功！" : "商品新增成功！";
      alert(successText);
      closeProductModal();
      resetForm();
      globalMessage(successText, "success");
      await loadProducts();
      switchAdminView("products");
    } catch (error) {
      console.error(error);
      const errorText = error.message || "儲存失敗。";
      setMessage("formMessage", errorText, "error");
      alert("儲存失敗：" + errorText + "\\n已保留目前填寫內容，請修正後再送出。");
    } finally {
      button.disabled = false; button.textContent = $("productId").value ? "儲存修改" : "儲存商品";
    }
  }
  async function togglePublish(id) {
    const p = state.products.find(item => String(item.id) === String(id));
    if (!p) return;
    const status = p.status === "published" ? "draft" : "published";
    const { error } = await client().from("products").update({
      status, published_at: status === "published" ? new Date().toISOString() : null
    }).eq("id", id);
    if (error) { globalMessage("更新上架狀態失敗：" + error.message, "error"); return; }
    globalMessage(status === "published" ? "商品已上架。" : "商品已轉為草稿。", "success");
    await loadProducts();
  }
  async function toggleOnSale(id) {
    const p = state.products.find(item => String(item.id) === String(id));
    if (!p) return;
    const isOnSale = p.is_on_sale === false;
    const { error } = await client().from("products").update({ is_on_sale: isOnSale }).eq("id", id);
    if (error) { globalMessage("更新開賣狀態失敗：" + error.message, "error"); return; }
    globalMessage(isOnSale ? "商品已恢復開賣。" : "商品已設為售完，前台購買按鈕將變灰。", "success");
    await loadProducts();
  }
  function renderGalleryPreview() {
    const items = state.galleryItems || [];
    $("galleryPreview").innerHTML = items.length ? items.map((item,i)=>`
      <div class="preview-item gallery-edit-item" draggable="true" data-gallery-index="${i}">
        <img src="${escapeHtml(item.kind==="existing" ? item.url : item.previewUrl)}" alt="商品照片 ${i+1}">
        <small>${i===0?"主圖":`照片 ${i+1}`}${item.kind==="new"?" · 待上傳":""}</small>
        <div class="gallery-item-actions">
          <button type="button" data-gallery-move="-1" ${i===0?"disabled":""} aria-label="照片往前">↑</button>
          <button type="button" data-gallery-move="1" ${i===items.length-1?"disabled":""} aria-label="照片往後">↓</button>
          <button type="button" data-gallery-remove aria-label="刪除照片">刪除</button>
        </div>
      </div>`).join("") : "<span>尚未設定商品照片</span>";
  }
  function previewGalleryFiles(files) {
    const picked = Array.from(files || []);
    if (picked.some(f => !["image/jpeg","image/png","image/webp"].includes(f.type) || f.size > 5*1024*1024)) {
      setMessage("formMessage", "請選擇 JPG、PNG、WebP，且每張圖片不得超過 5MB。", "error"); return;
    }
    for (const file of picked) {
      state.selectedFiles.push(file);
      state.galleryItems.push({kind:"new", file, previewUrl:URL.createObjectURL(file)});
    }
    $("productImages").value = "";
    renderGalleryPreview();
  }
  function moveGalleryItem(index, step) {
    const target = index + step;
    if (target < 0 || target >= state.galleryItems.length) return;
    const [item] = state.galleryItems.splice(index,1);
    state.galleryItems.splice(target,0,item);
    renderGalleryPreview();
  }

  let parsedSellerOrders = [];
  function parseSellerItem(raw) {
    const value = String(raw || "").trim();
    const parts = value.split(",");
    const productDetail = (parts.shift() || value).trim();
    const spec = parts.join(",");
    const sizeMatch = spec.match(/尺寸\s*[-：:]\s*([^,，]+)/i) || value.match(/尺寸\s*[-：:]\s*([^,，]+)/i);
    const colorMatch = spec.match(/顏色\s*[-：:]\s*([^,，]+)/i) || productDetail.match(/[-－]\s*(水洗黑|水洗灰|黑色|白色|米白|灰色|藍色|粉色|奶茶色)\s*$/i);
    // The first phrase is the storefront style name; the remaining phrase
    // describes the design/print and must not create another product style.
    const productStyle = productDetail.split(/\s+/)[0] || productDetail;
    return {
      product_name: productStyle,
      size: sizeMatch ? sizeMatch[1].trim() : "",
      color: colorMatch ? colorMatch[1].trim() : ""
    };
  }
  function isCancelledStatus(status) {
    return /取消|退貨|退款|作廢|未成立/i.test(String(status || ""));
  }
  async function readSellerExcel(file) {
    if (!window.XLSX) throw new Error("Excel 解析元件載入失敗，請重新整理後再試。");
    const buffer = await file.arrayBuffer();
    const book = XLSX.read(buffer, { type: "array", cellDates: false, dense: false });
    const cellText = (sheet, row, col) => {
      const address = XLSX.utils.encode_cell({ r: row, c: col });
      const cell = sheet[address];
      if (!cell) return "";
      const value = cell.v !== undefined && cell.v !== null ? cell.v : (cell.w ?? "");
      return String(value).replace(/[\r\n]+/g, " ").trim();
    };

    // This seller-export format has a stable layout:
    // row 3 = headers; E = order ID, D = order date, F = status,
    // H = recipient, M = item/specification, O = discounted price, P = quantity.
    const sheetName = book.SheetNames.includes("非訂單匯入")
      ? "非訂單匯入"
      : book.SheetNames[0];
    const sheet = book.Sheets[sheetName];
    if (!sheet) throw new Error("找不到可讀取的工作表。");

    const firstDataRow = 3; // zero-based row 3 = Excel row 4
    // Some seller exports contain an incorrect worksheet !ref (e.g. A1:AMO3)
    // even though actual item rows continue below row 3. Determine the last
    // real row from populated cell addresses instead of trusting !ref.
    const populatedRows = Object.keys(sheet)
      .map(address => /^([A-Z]+)(\d+)$/.exec(address))
      .filter(Boolean)
      .map(match => Number(match[2]) - 1);
    const lastDataRow = Math.max(firstDataRow, ...populatedRows);
    const c = { date: 3, order: 4, status: 5, recipient: 7, item: 12, price: 14, qty: 15 };

    let currentOrder = "", currentDate = "", currentStatus = "", currentRecipient = "";
    const aggregated = new Map();

    // A seller export leaves the order ID blank on continuation rows.
    // Carry forward the latest non-empty order metadata, then aggregate
    // identical item/specification rows within that order.
    for (let r = firstDataRow; r <= lastDataRow; r++) {
      const orderCell = cellText(sheet, r, c.order);
      if (orderCell) {
        currentOrder = orderCell;
        currentDate = cellText(sheet, r, c.date);
        currentStatus = cellText(sheet, r, c.status).replace(/\s+/g, " ").trim();
        currentRecipient = cellText(sheet, r, c.recipient);
      }

      const itemRaw = cellText(sheet, r, c.item);
      if (!currentOrder || !itemRaw) continue;

      const qtyRaw = cellText(sheet, r, c.qty).replace(/,/g, "").trim();
      const quantity = Number(qtyRaw);
      if (!Number.isFinite(quantity) || quantity <= 0) continue;

      const parsed = parseSellerItem(itemRaw);
      const priceRaw = cellText(sheet, r, c.price).replace(/,/g, "").trim();
      const unitPrice = Number(priceRaw) || 0;
      const normalizedItem = itemRaw.replace(/\s+/g, " ").trim();
      const aggregateKey = [currentOrder, normalizedItem, unitPrice].join("||");
      const existing = aggregated.get(aggregateKey);

      if (existing) {
        existing.quantity += quantity;
      } else {
        aggregated.set(aggregateKey, {
          external_order_id: currentOrder,
          order_date: currentDate,
          order_status: currentStatus,
          recipient: currentRecipient,
          product_name: parsed.product_name,
          raw_item_name: normalizedItem,
          size: parsed.size,
          color: parsed.color,
          quantity,
          unit_price: unitPrice,
          source_file: file.name
        });
      }
    }

    // Stable line keys make repeated uploads of the same order overwrite
    // the previous snapshot instead of adding duplicate quantities.
    const stableHash = value => {
      let hash = 2166136261;
      for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(16);
    };
    const output = [...aggregated.values()].map(row => ({
      ...row,
      line_key: `item-${stableHash(`${row.raw_item_name}||${row.unit_price}`)}`
    }));
    if (!output.length) {
      const sample = `E4=${cellText(sheet, 3, 4) || "(空白)"}；M4=${cellText(sheet, 3, 12) || "(空白)"}；P4=${cellText(sheet, 3, 15) || "(空白)"}`;
      throw new Error(`已讀取「${sheetName}」工作表，但沒有可匯入的商品明細。實際讀取值：${sample}。請截圖回傳這段訊息。`);
    }
    return output;
  }

  async function importSellerOrders() {
    const file = $("sellerOrderFile").files[0];
    if (!file) return;
    const btn = $("importSellerOrdersBtn");
    btn.disabled = true;
    $("orderImportStatus").textContent = "正在讀取 Excel…";
    try {
      parsedSellerOrders = await readSellerExcel(file);

      const orderIds = [...new Set(parsedSellerOrders.map(row => row.external_order_id))];
      const { data: existingRows, error: readError } = await client()
        .from("seller_order_lines")
        .select("id,external_order_id,line_key")
        .in("external_order_id", orderIds);
      if (readError) throw readError;

      // Upsert first. Existing matching order/item rows are updated to the
      // latest Excel quantities; newly added items are inserted.
      const { error: upsertError } = await client()
        .from("seller_order_lines")
        .upsert(parsedSellerOrders, { onConflict: "external_order_id,line_key" });
      if (upsertError) throw upsertError;

      // Sync Excel-owned order header fields only. Fulfillment status and notes are intentionally omitted.
      const orderHeaders = [...new Map(parsedSellerOrders.map(row => [row.external_order_id, {
        external_order_id: row.external_order_id,
        order_date: row.order_date || null,
        recipient: row.recipient || null,
        seller_status: row.order_status || null,
        source_file: row.source_file || file.name
      }])).values()];
      const { error: headerError } = await client().from("seller_orders")
        .upsert(orderHeaders, { onConflict: "external_order_id" });
      if (headerError) throw headerError;

      // Remove obsolete rows belonging to the imported orders only.
      // This also cleans up legacy row-number keys from earlier versions.
      const latestKeys = new Set(parsedSellerOrders.map(row => `${row.external_order_id}||${row.line_key}`));
      const staleIds = (existingRows || [])
        .filter(row => !latestKeys.has(`${row.external_order_id}||${row.line_key}`))
        .map(row => row.id);

      if (staleIds.length) {
        const { error: deleteError } = await client()
          .from("seller_order_lines")
          .delete()
          .in("id", staleIds);
        if (deleteError) throw deleteError;
      }

      const detailCount = parsedSellerOrders.length;
      $("orderImportStatus").textContent =
        `比對完成：${orderIds.length} 張訂單、${detailCount} 筆商品明細、${parsedSellerOrders.reduce((sum, row) => sum + Number(row.quantity || 0), 0)} 件商品。相同訂單已更新，不重複累加。`;
      $("orderImportStatus").className = "message success";
      await loadSellerOrderStats();
    } catch (err) {
      $("orderImportStatus").textContent = err.message || "匯入失敗";
      $("orderImportStatus").className = "message error";
    } finally {
      btn.disabled = false;
    }
  }
  async function loadSellerOrderStats(resetPage = true) {
    if (resetPage) orderCurrentPage = 1;
    const {data,error}=await client().from("seller_order_lines")
      .select("external_order_id,order_status,product_name,size,color,quantity");
    if(error) { $("orderImportStatus").textContent="訂單統計載入失敗："+error.message; return; }

    const all=data||[];
    const active=$("orderStatusFilter").value!=="all"
      ? all.filter(x=>!isCancelledStatus(x.order_status))
      : all;
    const search=($("orderSearch").value||"").trim().toLowerCase();
    const grouped=new Map(), orders=new Set(), products=new Set();
    let units=0;

    for(const x of active) {
      orders.add(x.external_order_id);
      products.add(x.product_name);
      units+=Number(x.quantity||0);
      const key=[x.product_name,x.size||"未標示",x.color||"未標示"].join("||");
      const g=grouped.get(key)||{
        product:x.product_name,size:x.size||"—",color:x.color||"—",
        quantity:0,orders:new Set()
      };
      g.quantity+=Number(x.quantity||0);
      g.orders.add(x.external_order_id);
      grouped.set(key,g);
    }

    $("orderCount").textContent=orders.size.toLocaleString();
    $("orderUnits").textContent=units.toLocaleString();
    $("orderProductCount").textContent=products.size.toLocaleString();

    const sizeRank = value => {
      const raw = String(value || "").trim().replace(/\\s+/g, "").toUpperCase();
      const child = raw.match(/^(?:兒童|童裝|童)?(\\d{2,3})$/);
      if (child) return { group: 0, value: Number(child[1]) };
      const adult = ["S","M","L","XL","2L","3L","4L","5L","6L"];
      const index = adult.indexOf(raw);
      if (index >= 0) return { group: 1, value: index };
      const numeric = raw.match(/^(\\d+(?:\\.\\d+)?)$/);
      if (numeric) return { group: 0, value: Number(numeric[1]) };
      return { group: 2, value: raw };
    };
    const compareSize = (a,b) => {
      const x=sizeRank(a), y=sizeRank(b);
      if (x.group !== y.group) return x.group-y.group;
      if (typeof x.value === "number" && typeof y.value === "number") return x.value-y.value;
      return String(x.value).localeCompare(String(y.value),"zh-Hant");
    };
    const rows=[...grouped.values()]
      .filter(g=>`${g.product} ${g.size} ${g.color}`.toLowerCase().includes(search));
    rows.sort((a,b) => {
      let result = 0;
      if (orderSortKey === "size") result = compareSize(a.size,b.size);
      else if (orderSortKey === "product") result = a.product.localeCompare(b.product,"zh-Hant");
      else if (orderSortKey === "color") result = a.color.localeCompare(b.color,"zh-Hant");
      else if (orderSortKey === "quantity") result = a.quantity-b.quantity;
      else if (orderSortKey === "orders") result = a.orders.size-b.orders.size;
      if (result === 0) result = compareSize(a.size,b.size) || a.color.localeCompare(b.color,"zh-Hant");
      return orderSortDirection === "asc" ? result : -result;
    });
    document.querySelectorAll("[data-order-sort]").forEach(button => {
      const key=button.dataset.orderSort;
      const active=key===orderSortKey;
      button.classList.toggle("active",active);
      const marker=button.querySelector("span");
      if(marker) marker.textContent=active?(orderSortDirection==="asc"?"↑":"↓"):"↕";
      button.setAttribute("aria-label", `${button.textContent.trim()}，${active?(orderSortDirection==="asc"?"升冪":"降冪"):"點擊排序"}`);
    });

    const pageSize = Number($("orderPageSize").value) || 10;
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    orderCurrentPage = Math.min(Math.max(1, orderCurrentPage), totalPages);
    const startIndex = (orderCurrentPage - 1) * pageSize;
    const pageRows = rows.slice(startIndex, startIndex + pageSize);

    $("orderStatsRows").innerHTML=pageRows.length
      ? pageRows.map(g=>`<tr><td>${escapeHtml(g.product)}</td><td>${escapeHtml(g.size)}</td><td>${escapeHtml(g.color)}</td><td><strong>${g.quantity}</strong></td><td>${g.orders.size}</td></tr>`).join("")
      : `<tr><td colspan="5">沒有符合的訂單資料</td></tr>`;

    $("orderPaginationInfo").textContent = rows.length
      ? `顯示 ${startIndex + 1}–${Math.min(startIndex + pageSize, rows.length)} 筆，共 ${rows.length} 筆｜第 ${orderCurrentPage} / ${totalPages} 頁`
      : "共 0 筆資料";
    $("orderPrevPage").disabled = orderCurrentPage <= 1;
    $("orderNextPage").disabled = orderCurrentPage >= totalPages;
  }

  function normalizeOrderDate(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const m = raw.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2,"0")}-${String(m[3]).padStart(2,"0")}`;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  }
  function cleanProductName(value) {
    return String(value || "").normalize("NFKC").trim();
  }
  function findCostProduct(orderRow, products) {
    const styleName = cleanProductName(orderRow.product_name);
    // Rule 1: the imported product style must exactly equal products.name.
    let match = products.find(product => cleanProductName(product.name) === styleName);
    if (match) return match;

    // Rule 2: use the original Excel item text. The product's exact name must
    // be the leading phrase; the next character must be a separator, not
    // merely a partial-word match.
    const raw = cleanProductName(orderRow.raw_item_name);
    if (!raw) return null;
    const candidates = products
      .filter(product => {
        const name = cleanProductName(product.name);
        if (!name || !raw.startsWith(name)) return false;
        const next = raw.slice(name.length, name.length + 1);
        return next === "" || /[\s,，、\-－_＿]/.test(next);
      })
      .sort((a,b) => cleanProductName(b.name).length - cleanProductName(a.name).length);
    return candidates[0] || null;
  }
  async function loadProfitAnalytics() {
    $("profitMatchMessage").textContent = "正在讀取訂單與商品成本…";
    const [{ data: orderRows, error: orderError }, { data: productRows, error: productError }] = await Promise.all([
      client().from("seller_order_lines").select("external_order_id,order_date,order_status,product_name,raw_item_name,quantity,unit_price"),
      client().from("products").select("id,name,price,compare_at_price")
    ]);
    if (orderError || productError) {
      $("profitMatchMessage").textContent = "營利資料讀取失敗：" + (orderError?.message || productError?.message);
      return;
    }

    const products = productRows || [];
    const daily = new Map();
    const detailRows = [];
    let revenue = 0, costTotal = 0, net = 0;
    let matchedLines = 0, unmatchedName = 0, missingCost = 0, excludedLines = 0;

    for (const row of (orderRows || [])) {
      if (isCancelledStatus(row.order_status)) { excludedLines++; continue; }
      const qty = Number(row.quantity || 0);
      const salePrice = Number(row.unit_price || 0);
      if (!(qty > 0)) continue;

      const product = findCostProduct(row, products);
      if (!product) {
        unmatchedName++;
        detailRows.push({
          order: row.external_order_id, date: normalizeOrderDate(row.order_date),
          sourceName: row.raw_item_name || row.product_name || "—",
          productName: "未找到完全相符的商品名稱",
          salePrice, unitCost: null, qty, revenue: salePrice * qty, cost: null, profit: null,
          status: "商品名稱不符"
        });
        continue;
      }

      if (product.compare_at_price === null || product.compare_at_price === undefined || String(product.compare_at_price).trim() === "") {
        missingCost++;
        detailRows.push({
          order: row.external_order_id, date: normalizeOrderDate(row.order_date),
          sourceName: row.raw_item_name || row.product_name || "—",
          productName: product.name, salePrice, unitCost: null, qty,
          revenue: salePrice * qty, cost: null, profit: null, status: "商品尚未填寫成本"
        });
        continue;
      }

      const unitCost = Number(product.compare_at_price);
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        missingCost++;
        detailRows.push({
          order: row.external_order_id, date: normalizeOrderDate(row.order_date),
          sourceName: row.raw_item_name || row.product_name || "—",
          productName: product.name, salePrice, unitCost: null, qty,
          revenue: salePrice * qty, cost: null, profit: null, status: "商品成本格式錯誤"
        });
        continue;
      }

      const lineRevenue = salePrice * qty;
      const lineCost = unitCost * qty;
      const lineProfit = lineRevenue - lineCost;
      revenue += lineRevenue;
      costTotal += lineCost;
      net += lineProfit;
      matchedLines++;
      const day = normalizeOrderDate(row.order_date);
      if (day) daily.set(day, (daily.get(day) || 0) + lineProfit);
      detailRows.push({
        order: row.external_order_id, date: day,
        sourceName: row.raw_item_name || row.product_name || "—",
        productName: product.name, salePrice, unitCost, qty,
        revenue: lineRevenue, cost: lineCost, profit: lineProfit, status: "已成功比對"
      });
    }

    $("profitRevenue").textContent = money(revenue);
    $("profitCost").textContent = money(costTotal);
    $("profitNet").textContent = money(net);
    const days = [...daily.keys()].sort();
    const values = days.map(day => daily.get(day));
    const canvas = $("profitTrendChart");
    if (profitTrendChart) profitTrendChart.destroy();
    if (window.Chart && canvas) {
      profitTrendChart = new Chart(canvas, {
        type: "line",
        data: {
          labels: days,
          datasets: [{
            label: "每日預估營利",
            data: values,
            borderColor: "#a86e59",
            backgroundColor: "rgba(168,110,89,.13)",
            fill: true,
            tension: .28,
            pointRadius: 3,
            pointHoverRadius: 5
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { intersect: false, mode: "index" },
          plugins: { legend: { display: true } },
          scales: { y: { ticks: { callback: value => "NT$ " + Number(value).toLocaleString("en-US") } } }
        }
      });
    } else {
      $("profitMatchMessage").textContent = "折線圖元件未載入，請確認網路可連線至 Chart.js。";
      return;
    }

    const detailBody = $("profitDetailRows");
    if (detailBody) {
      detailBody.innerHTML = detailRows.length ? detailRows.map(row => `
        <tr>
          <td>${escapeHtml(row.date || "—")}</td>
          <td>${escapeHtml(String(row.order || "—"))}</td>
          <td title="${escapeHtml(row.sourceName)}">${escapeHtml(row.sourceName)}</td>
          <td>${escapeHtml(row.productName)}</td>
          <td>${row.salePrice ? money(row.salePrice) : money(0)}</td>
          <td>${row.unitCost === null ? "—" : money(row.unitCost)}</td>
          <td>${row.qty}</td>
          <td>${row.profit === null ? "—" : money(row.profit)}</td>
          <td>${escapeHtml(row.status)}</td>
        </tr>`).join("") : `<tr><td colspan="9">目前沒有可計算的有效訂單。</td></tr>`;
    }
    $("profitMatchMessage").textContent =
      `成功比對 ${matchedLines} 筆明細；商品名稱不符 ${unmatchedName} 筆；商品未填成本／成本格式錯誤 ${missingCost} 筆；排除取消訂單 ${excludedLines} 筆。優惠價使用匯入 Excel 的單件優惠價，營收、成本及營利均乘上件數。`;
  }

  const FULFILLMENT_STATUSES = ["待叫貨","已叫貨","部分到貨","已到貨","已包貨","已寄出","退貨待處理","待重新包貨","退貨已結案","已完成"];
  const fmtDate = value => value ? new Date(value).toLocaleString("zh-TW", { hour12:false }) : "—";
  async function loadFulfillmentOrders() {
    const body = $("fulfillmentRows"); if (!body) return;
    body.innerHTML = `<tr><td colspan="7">正在載入訂單…</td></tr>`;
    try {
      const [{data: orders,error:oErr},{data: lines,error:lErr}] = await Promise.all([
        client().from("seller_orders").select("*").order("order_date",{ascending:false}),
        client().from("seller_order_lines").select("external_order_id,quantity")
      ]);
      if (oErr) throw oErr; if (lErr) throw lErr;
      const totals = new Map(); (lines||[]).forEach(x=>totals.set(x.external_order_id,(totals.get(x.external_order_id)||0)+Number(x.quantity||0)));
      fulfillmentOrders = (orders||[]).map(o=>({...o,total_quantity:totals.get(o.external_order_id)||0}));
      renderFulfillmentOrders();
    } catch(err) { body.innerHTML=`<tr><td colspan="7">載入失敗：${escapeHtml(err.message)}</td></tr>`; }
  }
  function fulfillmentSortValue(order, key) {
    if (key === "order_id") return String(order.external_order_id || "");
    if (key === "fulfillment_status") return FULFILLMENT_STATUSES.indexOf(order.fulfillment_status || "待叫貨");
    if (key === "order_date" || key === "updated_at") {
      const value = order[key];
      if (!value) return null;
      const time = new Date(value).getTime();
      return Number.isFinite(time) ? time : null;
    }
    return order[key] ?? "";
  }
  function fulfillmentSortLabel(key) {
    return key === "order_id" ? "訂單編號" : key === "order_date" ? "訂購日期" : key === "updated_at" ? "最後更新" : "管理狀態";
  }
  function renderFulfillmentOrders() {
    const q=($("fulfillmentSearch").value||"").trim().toLowerCase(), f=$("fulfillmentStatusFilter").value;
    const rows=fulfillmentOrders.filter(o=>(f==="all"||o.fulfillment_status===f)&&`${o.external_order_id} ${o.recipient||""}`.toLowerCase().includes(q));
    rows.sort((a,b)=>{
      const av=fulfillmentSortValue(a,fulfillmentSortKey), bv=fulfillmentSortValue(b,fulfillmentSortKey);
      // 缺少日期的訂單固定排在最後，不受升冪／降冪影響。
      if (av === null || av === "") return bv === null || bv === "" ? 0 : 1;
      if (bv === null || bv === "") return -1;
      let result;
      if (fulfillmentSortKey === "order_id") result=String(av).localeCompare(String(bv),"zh-TW",{numeric:true,sensitivity:"base"});
      else result=av < bv ? -1 : av > bv ? 1 : 0;
      return fulfillmentSortDirection === "asc" ? result : -result;
    });
    $("fulfillmentTotal").textContent=fulfillmentOrders.length;
    $("fulfillmentPending").textContent=fulfillmentOrders.filter(o=>["待叫貨","已叫貨","部分到貨","已到貨","已包貨","待重新包貨"].includes(o.fulfillment_status)).length;
    $("fulfillmentReturned").textContent=fulfillmentOrders.filter(o=>o.fulfillment_status==="退貨待處理").length;
    document.querySelectorAll("[data-fulfillment-sort]").forEach(button=>{
      const active=button.dataset.fulfillmentSort===fulfillmentSortKey;
      button.classList.toggle("is-sorted",active);
      button.setAttribute("aria-sort",active?(fulfillmentSortDirection==="asc"?"ascending":"descending"):"none");
      const arrow=button.querySelector(".sort-arrow");
      if(arrow)arrow.textContent=active?(fulfillmentSortDirection==="asc"?"↑":"↓"):"↕";
      button.title=active?`${fulfillmentSortLabel(fulfillmentSortKey)}：${fulfillmentSortDirection==="asc"?"由舊到新／小到大":"由新到舊／大到小"}`:`依${fulfillmentSortLabel(button.dataset.fulfillmentSort)}排序`;
    });
    $("fulfillmentRows").innerHTML=rows.length?rows.map(o=>`<tr><td>${escapeHtml(o.external_order_id)}</td><td>${escapeHtml(o.order_date||"—")}</td><td>${escapeHtml(o.recipient||"—")}</td><td>${o.total_quantity}</td><td><span class="fulfillment-status">${escapeHtml(o.fulfillment_status||"待叫貨")}</span></td><td>${fmtDate(o.updated_at)}</td><td><button class="btn btn-outline btn-small" data-open-fulfillment="${escapeHtml(o.external_order_id)}">查看／編輯</button></td></tr>`).join(""):`<tr><td colspan="7">沒有符合的訂單。請先到「訂單統計」匯入賣貨便 Excel。</td></tr>`;
  }
  function toggleFulfillmentSort(key) {
    if (fulfillmentSortKey === key) fulfillmentSortDirection = fulfillmentSortDirection === "asc" ? "desc" : "asc";
    else { fulfillmentSortKey = key; fulfillmentSortDirection = key === "order_id" ? "asc" : "desc"; }
    renderFulfillmentOrders();
  }
  async function openFulfillmentOrder(orderId) {
    try {
      const order=fulfillmentOrders.find(x=>x.external_order_id===orderId); if(!order) throw new Error("找不到訂單");
      activeFulfillmentOrder=order;
      const [{data:lines,error:le},{data:events,error:ee},{data:shipments,error:se}] = await Promise.all([
        client().from("seller_order_lines").select("id,product_name,raw_item_name,size,color,quantity,unit_price,arrived_quantity").eq("external_order_id",orderId).order("id"),
        client().from("seller_order_events").select("*").eq("external_order_id",orderId).order("created_at",{ascending:false}),
        client().from("seller_order_shipments").select("*").eq("external_order_id",orderId).order("shipment_no",{ascending:false})
      ]);
      if(le) throw le;if(ee) throw ee;if(se) throw se;
      $("fulfillmentModalTitle").textContent=`訂單 ${orderId}`;
      $("fulfillmentOrderInfo").innerHTML=`<p><b>收件人：</b>${escapeHtml(order.recipient||"—")}</p><p><b>訂購日期：</b>${escapeHtml(order.order_date||"—")}</p><p><b>賣貨便狀態：</b>${escapeHtml(order.seller_status||"—")}</p><p><b>目前管理狀態：</b>${escapeHtml(order.fulfillment_status||"待叫貨")}</p>`;
      $("fulfillmentNewStatus").value=order.fulfillment_status||"待叫貨";
      $("fulfillmentActionNote").value=""; $("fulfillmentOrderNotes").value=order.notes||"";
      $("returnActionPanel").hidden=order.fulfillment_status!=="退貨待處理";
      activeFulfillmentLines = lines || [];
      $("fulfillmentLineRows").innerHTML=activeFulfillmentLines.map(x=>`<tr><td>${escapeHtml(x.product_name||x.raw_item_name||"—")}</td><td>${escapeHtml(x.size||"—")}</td><td>${escapeHtml(x.color||"—")}</td><td>${Number(x.quantity||0)}</td><td>${Number(x.arrived_quantity||0)} / ${Number(x.quantity||0)}</td><td>${money(x.unit_price)}</td></tr>`).join("")||`<tr><td colspan="6">沒有商品明細</td></tr>`;
      renderArrivalProgressEditor();
      $("fulfillmentShipmentHistory").innerHTML=(shipments||[]).length?(shipments||[]).map(x=>`<article class="fulfillment-history-item"><b>第 ${x.shipment_no} 次寄出</b><p>寄出：${fmtDate(x.shipped_at)}｜${escapeHtml(x.shipped_by_email||"—")}</p><p>退回：${fmtDate(x.returned_at)}｜${escapeHtml(x.returned_by_email||"—")}</p>${x.return_reason?`<p>退回原因：${escapeHtml(x.return_reason)}</p>`:""}${x.tracking_number?`<p>物流單號：${escapeHtml(x.tracking_number)}</p>`:""}</article>`).join(""):`<p class="hint">尚無寄出／退回紀錄。</p>`;
      $("fulfillmentEventHistory").innerHTML=renderFulfillmentEventHistory(events||[]);
      $("fulfillmentModal").hidden=false; document.body.classList.add("modal-open");
    } catch(err) { globalMessage("訂單明細載入失敗："+err.message,"error"); }
  }
  function renderArrivalProgressEditor() {
    const panel = $("arrivalProgressPanel");
    if (!panel) return;
    const show = $("fulfillmentNewStatus").value === "部分到貨";
    panel.hidden = !show;
    $("saveFulfillmentStatus").hidden = show;
    if (!show) return;
    const rows = activeFulfillmentLines || [];
    $("arrivalProgressRows").innerHTML = rows.length ? rows.map(line => {
      const qty = Math.max(0, Number(line.quantity || 0));
      const arrived = Math.min(qty, Math.max(0, Number(line.arrived_quantity || 0)));
      return `<div class="arrival-progress-row"><div class="arrival-progress-product"><strong>${escapeHtml(line.product_name || line.raw_item_name || "商品")}</strong><span>${escapeHtml([line.size,line.color].filter(Boolean).join("／") || "未標示規格")}</span></div><div class="arrival-progress-qty"><span>已到貨</span><input type="number" min="0" max="${qty}" step="1" value="${arrived}" data-arrived-line-id="${line.id}" aria-label="${escapeHtml(line.product_name || "商品")} 已到貨數量"><small>/ ${qty} 件</small></div></div>`;
    }).join("") : `<p class="hint">此訂單沒有商品明細。</p>`;
    const total = rows.reduce((sum,line)=>sum+Number(line.quantity||0),0);
    const arrived = rows.reduce((sum,line)=>sum+Math.min(Number(line.quantity||0),Math.max(0,Number(line.arrived_quantity||0))),0);
    $("arrivalProgressSummary").textContent = `目前已到貨 ${arrived} / ${total} 件；請輸入每個商品實際收到的數量。`;
  }
  function setArrivalQuantities(mode) {
    document.querySelectorAll("[data-arrived-line-id]").forEach(input => {
      const line = activeFulfillmentLines.find(x=>String(x.id)===input.dataset.arrivedLineId);
      input.value = mode === "all" ? Number(line?.quantity||0) : 0;
    });
  }
  async function saveArrivalProgress() {
    const order = activeFulfillmentOrder;
    if (!order) return;
    const items = [...document.querySelectorAll("[data-arrived-line-id]")].map(input => ({
      line_id: Number(input.dataset.arrivedLineId), arrived_quantity: Number(input.value)
    }));
    if (!items.length) { globalMessage("沒有可更新的商品明細。","error"); return; }
    if (items.some(item=>!Number.isInteger(item.arrived_quantity) || item.arrived_quantity<0 || item.arrived_quantity>(activeFulfillmentLines.find(x=>Number(x.id)===item.line_id)?.quantity||0))) {
      globalMessage("已到貨數量必須是 0 到訂購件數之間的整數。","error"); return;
    }
    try {
      const {error}=await client().rpc("set_seller_order_arrival_progress",{
        p_order_id:order.external_order_id,p_items:items,p_note:$("fulfillmentActionNote").value.trim()
      });
      if(error) throw error;
      globalMessage("到貨數量已儲存，訂單狀態已自動更新。","success");
      await loadFulfillmentOrders();
      await openFulfillmentOrder(order.external_order_id);
    } catch(err) { globalMessage("儲存到貨進度失敗："+err.message,"error"); }
  }
  function renderFulfillmentEventHistory(events) {
    if (!events.length) return `<p class="hint">尚無操作履歷。</p>`;
    const fieldLabels = {order_date:"訂購日期",recipient:"收件人",seller_status:"賣貨便狀態",notes:"訂單備註",fulfillment_status:"出貨狀態"};
    return events.map(event => {
      const oldData = event.old_value && typeof event.old_value === "object" ? event.old_value : {};
      const newData = event.new_value && typeof event.new_value === "object" ? event.new_value : {};
      const isStatus = event.event_type === "狀態變更" && newData.fulfillment_status;
      const changedFields = Object.keys(newData);
      const summary = isStatus
        ? `<span class="fulfillment-event-change">修改為 <strong>${escapeHtml(newData.fulfillment_status)}</strong></span>`
        : changedFields.length
          ? `<span class="fulfillment-event-change">更新 ${changedFields.map(key => escapeHtml(fieldLabels[key] || key)).join("、")}</span>`
          : `<span class="fulfillment-event-change">${escapeHtml(event.event_type || "資料異動")}</span>`;
      const icon = isStatus ? "↻" : "✎";
      return `<article class="fulfillment-history-item fulfillment-event-item">
        <span class="fulfillment-event-icon ${isStatus ? "is-status" : "is-edit"}" aria-hidden="true">${icon}</span>
        <div class="fulfillment-event-content">
          <div class="fulfillment-event-heading"><b>${escapeHtml(event.event_type || "資料異動")}</b>${summary}</div>
          <p class="fulfillment-event-meta">${fmtDate(event.created_at)} <span>·</span> ${escapeHtml(event.actor_email || "未知使用者")}</p>
          ${event.note ? `<p class="fulfillment-event-note">${escapeHtml(event.note)}</p>` : ""}
        </div>
      </article>`;
    }).join("");
  }
  async function logOrderEvent(orderId,eventType,oldValue,newValue,note="") {
    const user=state.session?.user;
    const {error}=await client().from("seller_order_events").insert({external_order_id:orderId,event_type:eventType,old_value:oldValue??null,new_value:newValue??null,note,actor_id:user?.id||null,actor_email:user?.email||null});
    if(error) throw error;
  }
  async function changeFulfillmentStatus(nextStatus,note="") {
    const order=activeFulfillmentOrder;if(!order)return;
    const oldStatus=order.fulfillment_status||"待叫貨";
    if(nextStatus===oldStatus){globalMessage("狀態沒有變更。","error");return;}
    try {
      const {error}=await client().rpc("set_seller_order_fulfillment_status",{
        p_order_id:order.external_order_id,p_status:nextStatus,p_note:note
      });
      if(error)throw error;
      globalMessage("訂單狀態已更新，操作履歷及出貨紀錄已同步新增。","success");
      await loadFulfillmentOrders(); await openFulfillmentOrder(order.external_order_id);
    } catch(err){globalMessage("更新失敗："+err.message,"error");}
  }
  async function saveFulfillmentNotes(){
    const order=activeFulfillmentOrder;if(!order)return;
    const next=$("fulfillmentOrderNotes").value.trim(),old=order.notes||"";if(next===old){globalMessage("備註沒有變更。","error");return;}
    try{const {error}=await client().from("seller_orders").update({notes:next,updated_at:new Date().toISOString()}).eq("external_order_id",order.external_order_id);if(error)throw error;await loadFulfillmentOrders();await openFulfillmentOrder(order.external_order_id);globalMessage("備註已儲存，修改履歷已自動新增。","success");}catch(err){globalMessage("儲存失敗："+err.message,"error");}
  }
  async function closeFulfillmentModal(){ $("fulfillmentModal").hidden=true;document.body.classList.remove("modal-open");activeFulfillmentOrder=null; }

  function wireEvents() {
    renderSavedAccounts();
    document.querySelectorAll("[data-admin-view]").forEach(button => {
      button.addEventListener("click", () => switchAdminView(button.dataset.adminView));
    });
    $("sidebarToggle").addEventListener("click", () => {
      const collapsed = $("adminPanel").classList.toggle("sidebar-collapsed");
      $("sidebarToggle").textContent = collapsed ? "›" : "‹";
      $("sidebarToggle").title = collapsed ? "展開選單" : "收合選單";
      $("sidebarToggle").setAttribute("aria-label", $("sidebarToggle").title);
    });
    $("openCategoryModal").addEventListener("click", openCategoryModal);
    $("launchAddProduct").addEventListener("click", () => {
      resetForm();
      openProductModal();
    });
    $("closeProductModal").addEventListener("click", () => {
      if (confirm("確定關閉商品編輯視窗？尚未儲存的內容將會遺失。")) {
        closeProductModal();
        resetForm();
        switchAdminView("products");
      }
    });
    $("productModal").addEventListener("click", event => {
      if (event.target === $("productModal") && confirm("確定關閉商品編輯視窗？尚未儲存的內容將會遺失。")) {
        closeProductModal();
        resetForm();
        switchAdminView("products");
      }
    });
    $("closeCategoryModal").addEventListener("click", closeCategoryModal);
    $("cancelCategoryModal").addEventListener("click", closeCategoryModal);
    $("categoryModal").addEventListener("click", event => {
      if (event.target === $("categoryModal")) closeCategoryModal();
    });
    ["pointerdown","keydown","touchstart","scroll","mousemove"].forEach(eventName => {
      document.addEventListener(eventName, resetIdleLogoutTimer, { passive: true });
    });
    $("loginForm").addEventListener("submit", handleLogin);
    $("sellerOrderFile").addEventListener("change", async e => {
      const file=e.target.files[0]; $("importSellerOrdersBtn").disabled=!file;
      if(file) $("orderImportStatus").textContent=`已選擇：${file.name}`;
    });
    $("importSellerOrdersBtn").addEventListener("click", importSellerOrders);
    document.querySelectorAll("[data-order-sort]").forEach(button => {
      button.addEventListener("click", () => {
        const key=button.dataset.orderSort;
        if(orderSortKey===key) orderSortDirection=orderSortDirection==="asc"?"desc":"asc";
        else { orderSortKey=key; orderSortDirection="asc"; }
        loadSellerOrderStats(true);
      });
    });
    $("orderSearch").addEventListener("input", () => loadSellerOrderStats(true));
    $("orderStatusFilter").addEventListener("change", () => loadSellerOrderStats(true));
    $("orderPageSize").addEventListener("change", () => loadSellerOrderStats(true));
    $("orderPrevPage").addEventListener("click", () => {
      orderCurrentPage = Math.max(1, orderCurrentPage - 1);
      loadSellerOrderStats(false);
    });
    $("orderNextPage").addEventListener("click", () => {
      orderCurrentPage += 1;
      loadSellerOrderStats(false);
    });
    $("refreshFulfillmentBtn").addEventListener("click",loadFulfillmentOrders);
    $("fulfillmentSearch").addEventListener("input",renderFulfillmentOrders);
    $("fulfillmentStatusFilter").addEventListener("change",renderFulfillmentOrders);
    $("fulfillmentRows").addEventListener("click",e=>{const b=e.target.closest("[data-open-fulfillment]");if(b)openFulfillmentOrder(b.dataset.openFulfillment);});
    $("fulfillmentTableHead").addEventListener("click",e=>{const b=e.target.closest("[data-fulfillment-sort]");if(b)toggleFulfillmentSort(b.dataset.fulfillmentSort);});
    $("closeFulfillmentModal").addEventListener("click",closeFulfillmentModal);
    $("fulfillmentModal").addEventListener("click",e=>{if(e.target===$("fulfillmentModal"))closeFulfillmentModal();});
    $("fulfillmentNewStatus").addEventListener("change",renderArrivalProgressEditor);
    $("arrivalMarkAll").addEventListener("click",()=>setArrivalQuantities("all"));
    $("arrivalMarkNone").addEventListener("click",()=>setArrivalQuantities("none"));
    $("saveArrivalProgress").addEventListener("click",saveArrivalProgress);
    $("saveFulfillmentStatus").addEventListener("click",()=>changeFulfillmentStatus($("fulfillmentNewStatus").value,$("fulfillmentActionNote").value.trim()));
    $("closeReturnedOrder").addEventListener("click",()=>changeFulfillmentStatus("退貨已結案","退貨後選擇結案"));
    $("reshipReturnedOrder").addEventListener("click",()=>changeFulfillmentStatus("待重新包貨","退貨後重新寄給原客人"));
    $("saveFulfillmentNotes").addEventListener("click",saveFulfillmentNotes);
    $("logoutBtn").addEventListener("click", handleLogout);
    $("categoryForm").addEventListener("submit", createCategory);
    $("productForm").addEventListener("submit", saveProduct);
    $("resetFormBtn").addEventListener("click", resetForm);
    $("productImages").addEventListener("change", e => previewGalleryFiles(e.target.files));
    $("galleryPreview").addEventListener("click", e => {
      const card = e.target.closest("[data-gallery-index]");
      if (!card) return;
      const index = Number(card.dataset.galleryIndex);
      if (e.target.closest("[data-gallery-remove]")) {
        const item = state.galleryItems[index];
        if (item?.kind === "new") URL.revokeObjectURL(item.previewUrl);
        state.galleryItems.splice(index,1);
        renderGalleryPreview();
      } else {
        const move = e.target.closest("[data-gallery-move]");
        if (move) moveGalleryItem(index, Number(move.dataset.galleryMove));
      }
    });
    let draggedGalleryIndex = null;
    $("galleryPreview").addEventListener("dragstart", e => {
      const card = e.target.closest("[data-gallery-index]");
      if (!card) return;
      draggedGalleryIndex = Number(card.dataset.galleryIndex);
      e.dataTransfer.effectAllowed = "move";
    });
    $("galleryPreview").addEventListener("dragover", e => { if (e.target.closest("[data-gallery-index]")) e.preventDefault(); });
    $("galleryPreview").addEventListener("drop", e => {
      const card = e.target.closest("[data-gallery-index]");
      if (!card || draggedGalleryIndex === null) return;
      e.preventDefault();
      const to = Number(card.dataset.galleryIndex);
      const [item] = state.galleryItems.splice(draggedGalleryIndex,1);
      state.galleryItems.splice(to,0,item);
      draggedGalleryIndex = null;
      renderGalleryPreview();
    });
    $("addVariantBtn").addEventListener("click", () => variantRow());
    $("variantRows").addEventListener("click", e => {
      const remove = e.target.closest(".variant-remove");
      if (remove) {
        const rows = $("variantRows").querySelectorAll(".variant-row");
        if (rows.length > 1) remove.closest(".variant-row").remove();
        else {
          remove.closest(".variant-row").querySelectorAll("input").forEach(input => input.value = "");
        }
      }
    });
    $("productName").addEventListener("input", () => {
      if (!$("productId").value && !$("productSlug").dataset.edited) $("productSlug").value = slugify($("productName").value);
    });
    $("productSlug").addEventListener("input", () => $("productSlug").dataset.edited = "true");
    $("productSearch").addEventListener("input", renderProducts);
    $("statusFilter").addEventListener("change", renderProducts);
    $("refreshBtn").addEventListener("click", loadEverything);
    $("refreshProfitBtn").addEventListener("click", loadProfitAnalytics);
    $("productList").addEventListener("click", e => {
      const edit = e.target.closest("[data-edit-product]");
      const toggle = e.target.closest("[data-toggle-publish]");
      const saleToggle = e.target.closest("[data-toggle-sale]");
      if (edit) fillForm(edit.dataset.editProduct);
      if (toggle) togglePublish(toggle.dataset.togglePublish);
      if (saleToggle) toggleOnSale(saleToggle.dataset.toggleSale);
    });
  }
  async function init() {
    renderVariantRows([]);
    wireEvents();
    if (!client()) {
      setMessage("loginMessage", "Supabase 設定未載入，請確認 supabase-config.js、supabase-client.js 與網路連線。", "error");
      return;
    }
    const { data: { session }, error } = await client().auth.getSession();
    if (error) { setMessage("loginMessage", error.message, "error"); return; }
    if (session) {
      try { await verifyAdmin(session); showAdmin(session); }
      catch (error) { showLogin(); setMessage("loginMessage", error.message, "error"); }
    } else showLogin();

    client().auth.onAuthStateChange(async (_event, sessionNow) => {
      if (sessionNow && !state.session) {
        try { await verifyAdmin(sessionNow); showAdmin(sessionNow); }
        catch (error) { showLogin(); setMessage("loginMessage", error.message, "error"); }
      } else if (!sessionNow) showLogin();
    });
  }
  document.addEventListener("DOMContentLoaded", init);
})();
