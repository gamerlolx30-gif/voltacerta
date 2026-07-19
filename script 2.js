const initialStops = [
  "Av. Paulista, 1578, São Paulo - SP",
  "Rua Oscar Freire, 900, São Paulo - SP",
  "Praça da Sé, São Paulo - SP"
];

const stopsElement = document.querySelector("#stops");
const counterElement = document.querySelector("#counter");
const bottomStops = document.querySelector("#bottom-stops");
const bottomSummary = document.querySelector("#bottom-summary");
const errorElement = document.querySelector("#error");
const resultElement = document.querySelector("#result");
let stops = [...initialStops];

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function renderStops() {
  stopsElement.innerHTML = stops.map((address, index) => `
    <div class="stop">
      <span class="stop-number">${index + 1}</span>
      <input value="${escapeHtml(address)}" aria-label="Endereço da entrega ${index + 1}" data-index="${index}">
      <button class="remove" type="button" data-remove="${index}" aria-label="Remover entrega ${index + 1}">×</button>
    </div>`).join("");
  counterElement.textContent = `${stops.length}/10`;
  bottomStops.textContent = `${stops.length} ${stops.length === 1 ? "PARADA" : "PARADAS"}`;
}

stopsElement.addEventListener("input", (event) => {
  if (event.target.matches("input[data-index]")) stops[Number(event.target.dataset.index)] = event.target.value;
});

stopsElement.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  stops.splice(Number(button.dataset.remove), 1);
  bottomSummary.textContent = "Rota nova";
  renderStops();
});

document.querySelector("#add-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#new-stop");
  const address = input.value.trim();
  if (!address || stops.length >= 10) return;
  stops.push(address);
  input.value = "";
  renderStops();
});

function setLoading(active) {
  const buttons = [document.querySelector("#mobile-calculate"), document.querySelector("#desktop-calculate")];
  buttons.forEach((button) => {
    button.disabled = active;
    if (active) button.dataset.original = button.innerHTML;
    button.innerHTML = active ? "Calculando..." : button.dataset.original || button.innerHTML;
  });
}

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function geocode(address) {
  const params = new URLSearchParams({ q: address, format: "jsonv2", limit: "1", countrycodes: "br" });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
  if (!response.ok) throw new Error("O serviço de endereços está indisponível. Tente novamente.");
  const matches = await response.json();
  if (!matches[0]) throw new Error(`Endereço não encontrado: ${address}`);
  return { lat: Number(matches[0].lat), lon: Number(matches[0].lon), address };
}

async function calculateRoute() {
  const origin = document.querySelector("#origin").value.trim();
  const validStops = stops.map((item) => item.trim()).filter(Boolean);
  errorElement.hidden = true;
  if (!origin || validStops.length < 2) {
    errorElement.textContent = "Informe a saída e pelo menos duas entregas.";
    errorElement.hidden = false;
    return;
  }
  setLoading(true);
  try {
    const points = [];
    for (const address of [origin, ...validStops]) {
      points.push(await geocode(address));
      await wait(1050);
    }
    const coordinates = points.map((point) => `${point.lon},${point.lat}`).join(";");
    const response = await fetch(`https://router.project-osrm.org/trip/v1/driving/${coordinates}?source=first&roundtrip=true&overview=false&steps=false`);
    const data = await response.json();
    if (!response.ok || data.code !== "Ok" || !data.trips?.[0]) throw new Error("Não foi possível conectar todos os endereços.");
    const ordered = validStops.map((address, index) => ({ address, order: data.waypoints[index + 1].waypoint_index })).sort((a, b) => a.order - b.order);
    const distance = data.trips[0].distance / 1000;
    const minutes = Math.round(data.trips[0].duration / 60);
    const mapPath = ordered.map((item) => encodeURIComponent(item.address)).join("/");
    const mapUrl = `https://www.google.com/maps/dir/${encodeURIComponent(origin)}/${mapPath}/${encodeURIComponent(origin)}`;
    resultElement.innerHTML = `
      <div class="result-head"><p class="eyebrow">ROTA OTIMIZADA</p><span>✓ Pronta</span></div>
      <h2>Seu melhor caminho</h2>
      <div class="metrics"><div><strong>${distance.toFixed(1)}</strong><span>km no total</span></div><div><strong>${minutes}</strong><span>min dirigindo</span></div></div>
      <ol class="route-list">
        <li><b>S</b><div><small>SAÍDA</small><span>${escapeHtml(origin)}</span></div></li>
        ${ordered.map((item, index) => `<li><b>${index + 1}</b><div><small>ENTREGA ${index + 1}</small><span>${escapeHtml(item.address)}</span></div></li>`).join("")}
        <li><b>↩</b><div><small>RETORNO</small><span>${escapeHtml(origin)}</span></div></li>
      </ol>
      <a class="maps-link" href="${mapUrl}" target="_blank" rel="noreferrer">Abrir trajeto no Google Maps ↗</a>`;
    bottomSummary.textContent = `${distance.toFixed(1)} km`;
    resultElement.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    errorElement.textContent = error.message || "Não foi possível calcular a rota.";
    errorElement.hidden = false;
  } finally {
    setLoading(false);
  }
}

document.querySelector("#mobile-calculate").addEventListener("click", calculateRoute);
document.querySelector("#desktop-calculate").addEventListener("click", calculateRoute);
renderStops();
