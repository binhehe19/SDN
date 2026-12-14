/**
 * App logic - Xử lý UI cho JSON to Schema Converter + Express Route Generator
 */

let inputCounter = 0;
let lastConverter = null; // Lưu converter sau khi convertAll để dùng cho route generator

// ============== UI Functions ==============

function addJsonInput(name = "", jsonText = "") {
  inputCounter++;
  const container = document.getElementById("jsonInputs");

  const div = document.createElement("div");
  div.className = "json-input-group";
  div.id = `input-group-${inputCounter}`;
  div.innerHTML = `
    <div class="group-header">
      <label>Collection Name:</label>
      <input type="text" class="collection-name" placeholder="vd: customers, products, orders" value="${name}">
      <button class="btn-remove" onclick="removeInput(${inputCounter})">✕ Xóa</button>
    </div>
    <textarea class="json-data" placeholder='Paste JSON array vào đây...\nvd: [{"_id": {"$oid": "..."}, "name": "...", ...}]'>${jsonText}</textarea>
  `;

  container.appendChild(div);
}

function removeInput(id) {
  const el = document.getElementById(`input-group-${id}`);
  if (el) el.remove();
}

function convertAll() {
  const converter = new JsonToSchemaConverter();
  const groups = document.querySelectorAll(".json-input-group");
  let hasError = false;

  // Phase 1: Đăng ký tất cả collections
  groups.forEach((group) => {
    const name = group.querySelector(".collection-name").value.trim();
    const jsonText = group.querySelector(".json-data").value.trim();

    if (!name || !jsonText) return;

    try {
      const data = JSON.parse(jsonText);
      converter.registerCollection(name, data);
    } catch (e) {
      alert(`❌ Lỗi parse JSON cho "${name}": ${e.message}`);
      hasError = true;
    }
  });

  if (hasError) return;

  if (Object.keys(converter.collections).length === 0) {
    alert("⚠️ Vui lòng nhập ít nhất 1 JSON collection!");
    return;
  }

  // Phase 2: Convert tất cả
  const results = converter.convertAll();

  // Lưu converter để dùng cho route generator
  lastConverter = converter;

  // Phase 3: Hiển thị kết quả
  const outputContainer = document.getElementById("schemaOutputs");
  outputContainer.innerHTML = "";

  results.forEach((result) => {
    const div = document.createElement("div");
    div.className = "schema-output-group";
    div.innerHTML = `
      <div class="group-header">
        <h3>📄 ${result.fileName} (Model: ${result.modelName})</h3>
        <div>
          <button class="btn-copy" onclick="copyCode(this)">📋 Copy</button>
          <button class="btn-copy" onclick="downloadFile('${result.fileName}', this)">💾 Download</button>
        </div>
      </div>
      <pre><code>${escapeHtml(result.code)}</code></pre>
    `;
    outputContainer.appendChild(div);
  });

  // Phase 3.5: Sinh và hiển thị index.js
  const indexResult = converter.generateIndexCode();
  if (indexResult) {
    const indexDiv = document.createElement("div");
    indexDiv.className = "schema-output-group";
    indexDiv.innerHTML = `
      <div class="group-header">
        <h3>📦 ${indexResult.fileName} (Models Index)</h3>
        <div>
          <button class="btn-copy" onclick="copyCode(this)">📋 Copy</button>
          <button class="btn-copy" onclick="downloadFile('${indexResult.fileName}', this)">💾 Download</button>
        </div>
      </div>
      <pre><code>${escapeHtml(indexResult.code)}</code></pre>
    `;
    outputContainer.appendChild(indexDiv);
  }

  // Phase 4: Hiện Route Generator Section + tạo input cho từng collection
  showRouteInputs(converter);
}

function copyCode(btn) {
  const pre = btn.closest(".schema-output-group").querySelector("pre code");
  navigator.clipboard.writeText(pre.textContent).then(() => {
    const originalText = btn.textContent;
    btn.textContent = "✅ Đã copy!";
    setTimeout(() => (btn.textContent = originalText), 1500);
  });
}

function downloadFile(fileName, btn) {
  const pre = btn.closest(".schema-output-group").querySelector("pre code");
  const blob = new Blob([pre.textContent], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(text) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
  return text.replace(/[&<>"']/g, (m) => map[m]);
}

// ============== File Drop ==============

const fileDrop = document.getElementById("fileDrop");
const fileInput = document.getElementById("fileInput");

fileDrop.addEventListener("click", () => fileInput.click());

fileDrop.addEventListener("dragover", (e) => {
  e.preventDefault();
  fileDrop.classList.add("dragover");
});

fileDrop.addEventListener("dragleave", () => {
  fileDrop.classList.remove("dragover");
});

fileDrop.addEventListener("drop", (e) => {
  e.preventDefault();
  fileDrop.classList.remove("dragover");
  handleFiles(e.dataTransfer.files);
});

fileInput.addEventListener("change", (e) => {
  handleFiles(e.target.files);
});

function handleFiles(files) {
  Array.from(files).forEach((file) => {
    if (!file.name.endsWith(".json")) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const name = file.name.replace(".json", "");
      try {
        // Validate JSON
        JSON.parse(e.target.result);
        addJsonInput(name, e.target.result);
      } catch (err) {
        alert(`❌ File "${file.name}" không phải JSON hợp lệ: ${err.message}`);
      }
    };
    reader.readAsText(file);
  });
}

// ============== Sample Data ==============

function loadSample() {
  // Clear existing
  document.getElementById("jsonInputs").innerHTML = "";
  inputCounter = 0;

  const sampleCustomers = JSON.stringify([
    {
      _id: { $oid: "6936f4c6f2937fc51e5f7ca7" },
      name: "Nguyen Van A",
      phone: "0912345678",
      email: "vana@example.com",
      address: "Hanoi",
      __v: 0,
      createdAt: { $date: "2025-12-08T15:54:46.550Z" },
      updatedAt: { $date: "2025-12-08T15:54:46.550Z" },
    },
    {
      _id: { $oid: "6936f4c6f2937fc51e5f7ca8" },
      name: "Tran Thi B",
      phone: "0987654321",
      email: "ttb@example.com",
      address: "HCMC",
      __v: 0,
      createdAt: { $date: "2025-12-08T15:54:46.551Z" },
      updatedAt: { $date: "2025-12-08T15:54:46.551Z" },
    },
  ], null, 2);

  const sampleProducts = JSON.stringify([
    {
      _id: { $oid: "6936f4c6f2937fc51e5f7cab" },
      name: "Laptop Dell XPS 15",
      price: 35000000,
      category: "Laptop",
      stock: 20,
      __v: 0,
      createdAt: { $date: "2025-12-08T15:54:46.564Z" },
      updatedAt: { $date: "2025-12-08T15:54:46.564Z" },
    },
    {
      _id: { $oid: "6936f4c6f2937fc51e5f7cac" },
      name: "Logitech Mouse",
      price: 500000,
      category: "Accessories",
      stock: 100,
      __v: 0,
      createdAt: { $date: "2025-12-08T15:54:46.564Z" },
      updatedAt: { $date: "2025-12-08T15:54:46.564Z" },
    },
  ], null, 2);

  const sampleOrders = JSON.stringify([
    {
      _id: { $oid: "6936f4c6f2937fc51e5f7cb0" },
      customer_id: { $oid: "6936f4c6f2937fc51e5f7ca7" },
      items: [
        {
          product_id: { $oid: "6936f4c6f2937fc51e5f7cab" },
          quantity: 1,
          price_at_order: 35000000,
          total: 35000000,
        },
      ],
      total_amount: 35000000,
      payment_method: "Credit Card",
      status: "Completed",
      order_date: { $date: "2025-12-01T08:30:00.000Z" },
      __v: 0,
      createdAt: { $date: "2025-12-08T15:54:46.582Z" },
      updatedAt: { $date: "2025-12-08T15:54:46.582Z" },
    },
  ], null, 2);

  addJsonInput("customers", sampleCustomers);
  addJsonInput("products", sampleProducts);
  addJsonInput("orders", sampleOrders);
}

// ============== Khởi tạo ==============
// Thêm 1 input trống mặc định
addJsonInput();

// ============== Route Generator Functions ==============

/**
 * Hiển thị Route Generator section với inputs cho từng collection
 */
function showRouteInputs(converter) {
  const section = document.getElementById("routeSection");
  section.style.display = "block";

  const container = document.getElementById("routeInputs");
  container.innerHTML = "";

  // Reset route outputs
  document.getElementById("routeOutputs").innerHTML = "";

  for (const collName of Object.keys(converter.collections)) {
    const modelName = converter.toModelName(collName);
    const fields = converter.mergeAnalysis(
      converter.collections[collName].data,
      collName
    );

    // Tìm các ref fields để gợi ý
    const refFields = [];
    for (const [key, fieldDef] of Object.entries(fields)) {
      if (fieldDef.type === "mongoose.Schema.Types.ObjectId" && fieldDef.ref) {
        refFields.push({ field: key, ref: fieldDef.ref });
      }
      if (fieldDef.type === "ArrayOfObjects" && fieldDef.subSchema) {
        for (const [subKey, subDef] of Object.entries(fieldDef.subSchema)) {
          if (
            subDef.type === "mongoose.Schema.Types.ObjectId" &&
            subDef.ref
          ) {
            refFields.push({
              field: `${key}.${subKey}`,
              ref: subDef.ref,
            });
          }
        }
      }
      if (fieldDef.type === "ArrayOfObjectId" && fieldDef.ref) {
        refFields.push({ field: key, ref: fieldDef.ref });
      }
    }

    const refInfo =
      refFields.length > 0
        ? refFields
            .map((r) => `<strong>${r.field}</strong> → ${r.ref}`)
            .join(", ")
        : "Không có quan hệ ref";

    // Tạo sample response hint
    const sampleHint = generateSampleResponseHint(fields, converter, collName);

    const div = document.createElement("div");
    div.className = "route-input-group";
    div.dataset.collection = collName;
    div.innerHTML = `
      <h4>📦 ${collName} (Model: ${modelName})</h4>
      <div style="font-size:12px; color:#aaa; margin-bottom:8px;">
        🔗 Quan hệ: ${refInfo}
      </div>

      <label>📤 JSON Response mẫu (paste JSON bạn muốn API GET trả về - nếu muốn populate ref thì viết field ref là object):</label>
      <textarea class="route-sample-response" placeholder='Ví dụ: nếu muốn populate customer_id thành object customer:
${escapeHtml(JSON.stringify(sampleHint, null, 2))}'></textarea>

      <div class="checkbox-group">
        <input type="checkbox" id="customBody-${collName}" onchange="toggleCustomBody('${collName}')">
        <label for="customBody-${collName}">Tùy chỉnh req.body cho POST/PUT</label>
      </div>

      <div id="customBodyArea-${collName}" style="display:none;">
        <label>📥 req.body JSON cho POST/PUT (tùy chỉnh):</label>
        <textarea class="route-req-body" placeholder='Paste JSON req.body tùy chỉnh...'></textarea>
      </div>
    `;
    container.appendChild(div);
  }

  // Scroll đến section
  section.scrollIntoView({ behavior: "smooth" });
}

/**
 * Toggle hiện/ẩn custom req.body textarea
 */
function toggleCustomBody(collName) {
  const checkbox = document.getElementById(`customBody-${collName}`);
  const area = document.getElementById(`customBodyArea-${collName}`);
  area.style.display = checkbox.checked ? "block" : "none";
}

/**
 * Tạo JSON response mẫu gợi ý (với populate)
 */
function generateSampleResponseHint(fields, converter, collectionName) {
  const hint = {};
  for (const [key, fieldDef] of Object.entries(fields)) {
    if (fieldDef.type === "mongoose.Schema.Types.ObjectId" && fieldDef.ref) {
      // Gợi ý: nếu muốn populate thì viết là object
      hint[key] = { _id: "...", name: "..." };
    } else if (fieldDef.type === "String") {
      hint[key] = "value";
    } else if (fieldDef.type === "Number") {
      hint[key] = 0;
    } else if (fieldDef.type === "Boolean") {
      hint[key] = true;
    } else if (fieldDef.type === "Date") {
      hint[key] = "2025-01-01T00:00:00.000Z";
    } else if (fieldDef.type === "ArrayOfObjects" && fieldDef.subSchema) {
      const subHint = {};
      for (const [subKey, subDef] of Object.entries(fieldDef.subSchema)) {
        if (
          subDef.type === "mongoose.Schema.Types.ObjectId" &&
          subDef.ref
        ) {
          subHint[subKey] = { _id: "...", name: "..." };
        } else if (subDef.type === "Number") {
          subHint[subKey] = 0;
        } else {
          subHint[subKey] = "value";
        }
      }
      hint[key] = [subHint];
    } else if (fieldDef.type === "ArrayOfObjectId" && fieldDef.ref) {
      hint[key] = [{ _id: "...", name: "..." }];
    } else {
      hint[key] = "value";
    }
  }
  return hint;
}

/**
 * Sinh Express Routes từ inputs
 */
function generateRoutes() {
  if (!lastConverter) {
    alert("⚠️ Vui lòng chuyển đổi Schema trước!");
    return;
  }

  const routeGen = new ExpressRouteGenerator(lastConverter);
  const groups = document.querySelectorAll(".route-input-group");
  const sampleResponses = {};
  const customReqBodies = {};
  let hasError = false;

  groups.forEach((group) => {
    const collName = group.dataset.collection;

    // Parse sample response
    const sampleText = group
      .querySelector(".route-sample-response")
      .value.trim();
    if (sampleText) {
      try {
        sampleResponses[collName] = JSON.parse(sampleText);
      } catch (e) {
        alert(
          `❌ Lỗi parse JSON response mẫu cho "${collName}": ${e.message}`
        );
        hasError = true;
      }
    }

    // Parse custom req body
    const bodyText = group.querySelector(".route-req-body");
    if (bodyText && bodyText.value.trim()) {
      try {
        customReqBodies[collName] = JSON.parse(bodyText.value.trim());
      } catch (e) {
        alert(
          `❌ Lỗi parse req.body JSON cho "${collName}": ${e.message}`
        );
        hasError = true;
      }
    }
  });

  if (hasError) return;

  // Generate tất cả
  const result = routeGen.generateAll(sampleResponses, customReqBodies);

  // Hiển thị kết quả
  const outputContainer = document.getElementById("routeOutputs");
  outputContainer.innerHTML = "";

  // Hiển thị từng route file
  result.routes.forEach((route) => {
    const div = document.createElement("div");
    div.className = "route-output-group";
    div.innerHTML = `
      <div class="group-header">
        <h3>🛣️ routes/${route.fileName} (${route.modelName})</h3>
        <div>
          <button class="btn-copy" onclick="copyCode(this)">📋 Copy</button>
          <button class="btn-copy" onclick="downloadFile('${route.fileName}', this)">💾 Download</button>
        </div>
      </div>
      <pre><code>${escapeHtml(route.code)}</code></pre>
    `;
    outputContainer.appendChild(div);
  });

  // Hiển thị server.js
  const serverDiv = document.createElement("div");
  serverDiv.className = "route-output-group";
  serverDiv.innerHTML = `
    <div class="group-header">
      <h3>🖥️ ${result.server.fileName} (Server Entry Point)</h3>
      <div>
        <button class="btn-copy" onclick="copyCode(this)">📋 Copy</button>
        <button class="btn-copy" onclick="downloadFile('${result.server.fileName}', this)">💾 Download</button>
      </div>
    </div>
    <pre><code>${escapeHtml(result.server.code)}</code></pre>
  `;
  outputContainer.appendChild(serverDiv);
}
