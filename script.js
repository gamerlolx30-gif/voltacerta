const initialStops = ["", ""];

const stopsElement = document.querySelector("#stops");
const counterElement = document.querySelector("#counter");
const bottomStops = document.querySelector("#bottom-stops");
const bottomSummary = document.querySelector("#bottom-summary");
const errorElement = document.querySelector("#error");
const resultElement = document.querySelector("#result");
let stops = [...initialStops];
let stopCoords = stops.map(() => null);
let originCoord = null;
let appLocation = null;
let deviceLocation = null;
let locationPromise = null;
const searchTimers = new WeakMap();
const searchControllers = new WeakMap();
const SUPABASE_REST_URL = "https://niqdzziwamcpetksycfy.supabase.co/rest/v1";
const SUPABASE_KEY = "sb_publishable_1c_mfiw2Ko5h7YXuGBbWAQ_RKAWskli";
const SUPABASE_URL = SUPABASE_REST_URL.replace("/rest/v1", "");
const supabaseClient = window.supabase?.createClient(SUPABASE_URL, SUPABASE_KEY);
let currentSession = null;
let savedPlaces = { casa: "", trabalho: "" };
let authMode = "signin";
let returnToOrigin = true;
let navigationPreference = "maps";
try {
  navigationPreference = localStorage.getItem("volta-certa-navigation") === "waze" ? "waze" : "maps";
} catch {}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function wazeUrlFor(address) {
  return `https://waze.com/ul?q=${encodeURIComponent(address)}&navigate=yes&utm_source=volta_certa`;
}

function renderStops() {
  stopsElement.innerHTML = stops.map((address, index) => `
    <div class="stop">
      <span class="stop-number">${index + 1}</span>
      <input value="${escapeHtml(address)}" placeholder="Entrega ${index + 1}" aria-label="Endereço da entrega ${index + 1}" data-index="${index}">
      <button class="remove" type="button" data-remove="${index}" aria-label="Remover entrega ${index + 1}">×</button>
    </div>`).join("");
  counterElement.textContent = `${stops.length}/10`;
  bottomStops.textContent = `${stops.length} ${stops.length === 1 ? "PARADA" : "PARADAS"}`;
  stopsElement.querySelectorAll("input[data-index]").forEach((input) => setupAutocomplete(input, "stop"));
}

stopsElement.addEventListener("input", (event) => {
  if (!event.target.matches("input[data-index]")) return;
  const index = Number(event.target.dataset.index);
  stops[index] = event.target.value;
  stopCoords[index] = null;
});

stopsElement.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  const index = Number(button.dataset.remove);
  stops.splice(index, 1);
  stopCoords.splice(index, 1);
  bottomSummary.textContent = "Rota nova";
  renderStops();
});

document.querySelector("#add-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#new-stop");
  const address = input.value.trim();
  if (!address || stops.length >= 10) return;
  stops.push(address);
  stopCoords.push(null);
  input.value = "";
  renderStops();
});

function setLoading(active) {
  [document.querySelector("#mobile-calculate"), document.querySelector("#desktop-calculate")].forEach((button) => {
    button.disabled = active;
    if (active) button.dataset.original = button.innerHTML;
    button.innerHTML = active ? "Calculando..." : button.dataset.original || button.innerHTML;
  });
}

function localSearchExtent(location) {
  if (!location) return "";
  const latitudeRadius = 0.45;
  const longitudeRadius = latitudeRadius / Math.max(Math.cos(location.lat * Math.PI / 180), 0.35);
  return [
    location.lon - longitudeRadius,
    location.lat - latitudeRadius,
    location.lon + longitudeRadius,
    location.lat + latitudeRadius
  ].map((value) => value.toFixed(6)).join(",");
}

async function geocode(address, magicKey = "", localOnly = false) {
  const params = new URLSearchParams({
    SingleLine: address,
    countryCode: "BRA",
    sourceCountry: "BRA",
    preferredLabelValues: "localCity",
    maxLocations: "1",
    outFields: "Match_addr",
    f: "json"
  });
  if (magicKey) params.set("magicKey", magicKey);
  if (appLocation) params.set("location", `${appLocation.lon},${appLocation.lat}`);
  if (localOnly && appLocation) params.set("searchExtent", localSearchExtent(appLocation));
  const response = await fetch(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?${params}`);
  if (!response.ok) throw new Error("O serviço de endereços está indisponível. Tente novamente.");
  const data = await response.json();
  const match = data.candidates?.[0];
  if (!match) throw new Error(`Endereço não encontrado: ${address}`);
  return { lat: match.location.y, lon: match.location.x, address };
}

function closeSuggestions(input) {
  input.closest(".field, .stop, .add-form, .places-form label")?.querySelector(".suggestions")?.remove();
  input.setAttribute("aria-expanded", "false");
}

function attachSuggestionsWithoutScroll(input, list) {
  const container = input.closest(".field, .stop, .add-form, .places-form label");
  if (!container) return;
  const scrollTop = window.scrollY;
  container.appendChild(list);
  input.setAttribute("aria-expanded", "true");
  const restorePosition = () => {
    if (document.activeElement === input && Math.abs(window.scrollY - scrollTop) > 1) {
      window.scrollTo(window.scrollX, scrollTop);
    }
  };
  requestAnimationFrame(() => {
    restorePosition();
    requestAnimationFrame(restorePosition);
  });
}

function normalizeSearchTerm(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-BR");
}

async function showSuggestions(input, kind) {
  const query = input.value.trim();
  closeSuggestions(input);
  if (query.length < 3) return;
  searchControllers.get(input)?.abort();
  const controller = new AbortController();
  searchControllers.set(input, controller);
  try {
    await Promise.race([requestDeviceLocation(), new Promise((resolve) => setTimeout(resolve, 1400))]);

    const fetchSuggestions = async (localOnly) => {
      const params = new URLSearchParams({
        text: query,
        countryCode: "BRA",
        sourceCountry: "BRA",
        preferredLabelValues: "localCity",
        returnCollections: "false",
        partialHouseNumber: "true",
        maxSuggestions: "8",
        f: "json"
      });
      if (appLocation) params.set("location", `${appLocation.lon},${appLocation.lat}`);
      if (localOnly && appLocation) params.set("searchExtent", localSearchExtent(appLocation));
      const response = await fetch(`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?${params}`, { signal: controller.signal });
      if (!response.ok) return [];
      const data = await response.json();
      return (data.suggestions || []).map((suggestion) => ({ ...suggestion, localOnly }));
    };

    const normalizedQuery = normalizeSearchTerm(query);
    const savedSuggestions = Object.entries(savedPlaces)
      .filter(([label, address]) => address && normalizeSearchTerm(label).startsWith(normalizedQuery))
      .map(([label, address]) => ({ text: address, magicKey: "", localOnly: false, savedLabel: label }));
    const localSuggestions = appLocation ? await fetchSuggestions(true) : [];
    const broadSuggestions = localSuggestions.length < 8 ? await fetchSuggestions(false) : [];
    const seen = new Set();
    const suggestions = [...savedSuggestions, ...localSuggestions, ...broadSuggestions].filter((suggestion) => {
      const key = suggestion.text.toLocaleLowerCase("pt-BR");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 8);
    if (input.value.trim() !== query || !suggestions.length) return;
    const list = document.createElement("div");
    list.className = "suggestions";
    list.setAttribute("role", "listbox");
    suggestions.forEach((suggestion) => {
      const parts = suggestion.text.split(",");
      const title = suggestion.savedLabel
        ? suggestion.savedLabel.charAt(0).toUpperCase() + suggestion.savedLabel.slice(1)
        : parts.shift()?.trim() || suggestion.text;
      const detail = suggestion.savedLabel ? suggestion.text : parts.join(",").trim();
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "option");
      button.innerHTML = `<b>${escapeHtml(title)}</b><small>${escapeHtml(detail || "Brasil")}</small>`;
      button.addEventListener("pointerdown", async (event) => {
        event.preventDefault();
        input.value = suggestion.text;
        closeSuggestions(input);
        bottomSummary.textContent = "Rota nova";
        if (kind === "new") {
          if (stops.length >= 10) return;
          let coord = null;
          try {
            coord = await geocode(suggestion.text, suggestion.magicKey, suggestion.localOnly);
          } catch {}
          stops.push(suggestion.text);
          stopCoords.push(coord);
          input.value = "";
          renderStops();
          return;
        }
        if (kind.startsWith("place-")) return;
        try {
          const coord = await geocode(suggestion.text, suggestion.magicKey, suggestion.localOnly);
          if (kind === "origin") {
            originCoord = coord;
            appLocation = coord;
          } else {
            const index = Number(input.dataset.index);
            stops[index] = suggestion.text;
            stopCoords[index] = coord;
          }
        } catch {
          if (kind === "origin") originCoord = null;
        }
      });
      list.appendChild(button);
    });
    attachSuggestionsWithoutScroll(input, list);
  } catch (error) {
    if (error.name !== "AbortError") closeSuggestions(input);
  }
}

function setupAutocomplete(input, kind) {
  input.setAttribute("autocomplete", "off");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.addEventListener("input", () => {
    if (kind === "origin") {
      originCoord = null;
      if (deviceLocation) appLocation = deviceLocation;
    }
    closeSuggestions(input);
    clearTimeout(searchTimers.get(input));
    searchTimers.set(input, setTimeout(() => showSuggestions(input, kind), 450));
  });
  input.addEventListener("blur", () => setTimeout(() => closeSuggestions(input), 160));
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") closeSuggestions(input); });
}

function requestDeviceLocation() {
  if (deviceLocation) return Promise.resolve(deviceLocation);
  if (locationPromise) return locationPromise;
  if (!navigator.geolocation) return Promise.resolve(null);
  locationPromise = new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        deviceLocation = { lon: coords.longitude, lat: coords.latitude };
        if (!originCoord) appLocation = deviceLocation;
        resolve(deviceLocation);
      },
      () => {
        locationPromise = null;
        resolve(null);
      },
      { enableHighAccuracy: false, timeout: 5000, maximumAge: 600000 }
    );
  });
  return locationPromise;
}

function getFrequentOrigins() {
  try {
    return JSON.parse(localStorage.getItem("volta-certa-origins") || "[]")
      .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed)
      .slice(0, 5);
  } catch {
    return [];
  }
}

function recordOrigin(address) {
  try {
    const saved = JSON.parse(localStorage.getItem("volta-certa-origins") || "[]");
    const existing = saved.find((item) => item.address.toLowerCase() === address.toLowerCase());
    if (existing) {
      existing.count += 1;
      existing.lastUsed = Date.now();
    } else {
      saved.push({ address, count: 1, lastUsed: Date.now() });
    }
    saved.sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed);
    localStorage.setItem("volta-certa-origins", JSON.stringify(saved.slice(0, 10)));
  } catch {}
}

function showFrequentOrigins(input) {
  if (input.value.trim()) return;
  const origins = getFrequentOrigins();
  if (!origins.length) return;
  closeSuggestions(input);
  const list = document.createElement("div");
  list.className = "suggestions frequent-origins";
  list.setAttribute("role", "listbox");
  origins.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "option");
    button.innerHTML = `<b>${escapeHtml(item.address)}</b><small>Usado ${item.count} ${item.count === 1 ? "vez" : "vezes"}</small>`;
    button.addEventListener("pointerdown", async (event) => {
      event.preventDefault();
      input.value = item.address;
      closeSuggestions(input);
      try {
        originCoord = await geocode(item.address);
        appLocation = originCoord;
      } catch {
        originCoord = null;
      }
    });
    list.appendChild(button);
  });
  input.closest(".field").appendChild(list);
  input.setAttribute("aria-expanded", "true");
}

async function saveRoute(route) {
  if (!supabaseClient || !currentSession?.user) return;
  try {
    const { error } = await supabaseClient.from("routes").insert({ ...route, user_id: currentSession.user.id });
    if (error) console.warn("A rota foi calculada, mas ainda não pôde ser salva no banco.");
  } catch {
    console.warn("A rota foi calculada sem conexão com o banco.");
  }
}

const accountButton = document.querySelector("#account-button");
const accountDialog = document.querySelector("#account-dialog");
const authView = document.querySelector("#auth-view");
const profileView = document.querySelector("#profile-view");
const authForm = document.querySelector("#auth-form");
const authMessage = document.querySelector("#auth-message");
const placesMessage = document.querySelector("#places-message");
const savedAddressesElement = document.querySelector("#saved-addresses");

function showMessage(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle("is-error", isError);
  element.hidden = false;
}

function friendlyAuthError(message = "") {
  if (/invalid login credentials/i.test(message)) return "E-mail ou senha incorretos.";
  if (/email not confirmed/i.test(message)) return "Confirme seu e-mail antes de entrar.";
  if (/already registered|already been registered/i.test(message)) return "Este e-mail já possui uma conta.";
  if (/password/i.test(message)) return "Use uma senha com pelo menos 6 caracteres.";
  return "Não foi possível concluir. Tente novamente.";
}

function renderSavedPlaces() {
  savedAddressesElement.querySelectorAll("[data-place]").forEach((button) => {
    button.classList.toggle("empty-place", !savedPlaces[button.dataset.place]);
    button.title = savedPlaces[button.dataset.place] || "Adicionar endereço";
  });
  document.querySelector("#home-address").value = savedPlaces.casa;
  document.querySelector("#work-address").value = savedPlaces.trabalho;
}

async function loadSavedPlaces() {
  savedPlaces = { casa: "", trabalho: "" };
  if (!supabaseClient || !currentSession?.user) return renderSavedPlaces();
  const { data, error } = await supabaseClient.from("saved_places").select("label,address");
  if (!error) data.forEach((place) => { savedPlaces[place.label] = place.address; });
  renderSavedPlaces();
}

function renderAccount() {
  const user = currentSession?.user;
  authView.hidden = Boolean(user);
  profileView.hidden = !user;
  savedAddressesElement.hidden = !user;
  accountButton.classList.toggle("signed-in", Boolean(user));
  accountButton.querySelector("b").textContent = user ? user.email.split("@")[0] : "Entrar";
  if (user) document.querySelector("#account-email").textContent = user.email;
}

async function applySession(session) {
  currentSession = session;
  renderAccount();
  await loadSavedPlaces();
}

function openAccount() {
  if (!accountDialog.open) accountDialog.showModal();
}

function promptAccountOnFirstVisit() {
  if (currentSession?.user) return;
  try {
    if (localStorage.getItem("volta-certa-auth-prompted")) return;
    localStorage.setItem("volta-certa-auth-prompted", "true");
  } catch {}
  openAccount();
}

accountButton.addEventListener("click", openAccount);
document.querySelector("#close-account").addEventListener("click", () => accountDialog.close());
accountDialog.addEventListener("click", (event) => {
  if (event.target === accountDialog) accountDialog.close();
});

document.querySelector("#toggle-auth").addEventListener("click", () => {
  authMode = authMode === "signin" ? "signup" : "signin";
  document.querySelector("#account-title").textContent = authMode === "signin" ? "Entrar" : "Criar conta";
  document.querySelector("#auth-submit").textContent = authMode === "signin" ? "Entrar" : "Criar conta";
  document.querySelector("#toggle-auth").textContent = authMode === "signin" ? "Criar uma conta" : "Já tenho uma conta";
  document.querySelector("#auth-password").autocomplete = authMode === "signin" ? "current-password" : "new-password";
  authMessage.hidden = true;
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!supabaseClient) return showMessage(authMessage, "Serviço de conta indisponível.", true);
  const email = document.querySelector("#auth-email").value.trim();
  const password = document.querySelector("#auth-password").value;
  const button = document.querySelector("#auth-submit");
  button.disabled = true;
  authMessage.hidden = true;
  const result = authMode === "signin"
    ? await supabaseClient.auth.signInWithPassword({ email, password })
    : await supabaseClient.auth.signUp({ email, password });
  button.disabled = false;
  if (result.error) return showMessage(authMessage, friendlyAuthError(result.error.message), true);
  if (authMode === "signup" && !result.data.session) {
    showMessage(authMessage, "Conta criada. Abra o e-mail de confirmação para continuar.");
    return;
  }
  authForm.reset();
  await applySession(result.data.session);
});

document.querySelector("#places-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!supabaseClient || !currentSession?.user) return;
  const values = {
    casa: document.querySelector("#home-address").value.trim(),
    trabalho: document.querySelector("#work-address").value.trim()
  };
  const rows = Object.entries(values).filter(([, address]) => address).map(([label, address]) => ({
    user_id: currentSession.user.id,
    label,
    address,
    updated_at: new Date().toISOString()
  }));
  placesMessage.hidden = true;
  const { error } = rows.length
    ? await supabaseClient.from("saved_places").upsert(rows, { onConflict: "user_id,label" })
    : { error: null };
  if (error) return showMessage(placesMessage, "Não foi possível salvar. Verifique a configuração do banco.", true);
  const removedLabels = Object.entries(values).filter(([, address]) => !address).map(([label]) => label);
  if (removedLabels.length) await supabaseClient.from("saved_places").delete().in("label", removedLabels);
  savedPlaces = values;
  renderSavedPlaces();
  showMessage(placesMessage, "Endereços salvos.");
});

document.querySelector("#sign-out").addEventListener("click", async () => {
  if (supabaseClient) await supabaseClient.auth.signOut({ scope: "local" });
  accountDialog.close();
});

savedAddressesElement.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-place]");
  if (!button) return;
  const address = savedPlaces[button.dataset.place];
  if (!address) {
    openAccount();
    setTimeout(() => document.querySelector(button.dataset.place === "casa" ? "#home-address" : "#work-address").focus(), 80);
    return;
  }
  const originInput = document.querySelector("#origin");
  originInput.value = address;
  bottomSummary.textContent = "Rota nova";
  try {
    originCoord = await geocode(address);
    appLocation = originCoord;
  } catch {
    originCoord = null;
  }
});

setupAutocomplete(document.querySelector("#home-address"), "place-casa");
setupAutocomplete(document.querySelector("#work-address"), "place-trabalho");

if (supabaseClient) {
  supabaseClient.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => applySession(session), 0);
  });
  supabaseClient.auth.getSession().then(async ({ data }) => {
    await applySession(data.session);
    promptAccountOnFirstVisit();
  });
} else {
  promptAccountOnFirstVisit();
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
    const points = [originCoord?.address === origin ? originCoord : await geocode(origin)];
    for (let index = 0; index < validStops.length; index++) {
      const selected = stopCoords[index];
      points.push(selected?.address === validStops[index] ? selected : await geocode(validStops[index]));
    }
    const coordinates = points.map((point) => `${point.lon},${point.lat}`).join(";");
    const tripOptions = returnToOrigin
      ? "source=first&roundtrip=true"
      : "source=first&destination=last&roundtrip=false";
    const response = await fetch(`https://router.project-osrm.org/trip/v1/driving/${coordinates}?${tripOptions}&overview=false&steps=false`);
    const data = await response.json();
    if (!response.ok || data.code !== "Ok" || !data.trips?.[0]) throw new Error("Não foi possível conectar todos os endereços.");
    const ordered = validStops.map((address, index) => ({ address, order: data.waypoints[index + 1].waypoint_index })).sort((a, b) => a.order - b.order);
    const distance = data.trips[0].distance / 1000;
    const minutes = Math.round(data.trips[0].duration / 60);
    const mapPath = ordered.map((item) => encodeURIComponent(item.address)).join("/");
    const mapUrl = `https://www.google.com/maps/dir/${encodeURIComponent(origin)}/${mapPath}${returnToOrigin ? `/${encodeURIComponent(origin)}` : ""}`;
    recordOrigin(origin);
    saveRoute({
      origin,
      stops: validStops,
      ordered_stops: ordered.map((item) => item.address),
      distance_km: Number(distance.toFixed(2)),
      duration_minutes: minutes
    });
    resultElement.innerHTML = `
      <div class="result-head"><p class="eyebrow">MELHOR ROTA</p><button class="close-result" type="button" aria-label="Fechar resultado">×</button></div>
      <h2>${distance.toFixed(1)} km · ${minutes} min</h2>
      <ol class="route-list">
        <li><b>S</b><div><small>SAÍDA</small><span>${escapeHtml(origin)}</span></div></li>
        ${ordered.map((item, index) => `<li><b>${index + 1}</b><div><small>ENTREGA ${index + 1}</small><span>${escapeHtml(item.address)}</span></div>${navigationPreference === "waze" ? `<a class="waze-stop" href="${wazeUrlFor(item.address)}" target="_blank" rel="noreferrer">IR NO WAZE</a>` : ""}</li>`).join("")}
        ${returnToOrigin ? `<li><b>↩</b><div><small>RETORNO</small><span>${escapeHtml(origin)}</span></div>${navigationPreference === "waze" ? `<a class="waze-stop" href="${wazeUrlFor(origin)}" target="_blank" rel="noreferrer">IR NO WAZE</a>` : ""}</li>` : ""}
      </ol>
      ${navigationPreference === "maps"
        ? `<div class="navigation-actions maps-only"><a class="maps-link" href="${mapUrl}" target="_blank" rel="noreferrer">Começar no Google Maps →</a></div>`
        : `<p class="waze-hint">Use o botão de cada endereço para seguir a ordem calculada.</p>`}`;
    resultElement.hidden = false;
    bottomSummary.textContent = `${distance.toFixed(1)} km`;
  } catch (error) {
    errorElement.textContent = error.message || "Não foi possível calcular a rota.";
    errorElement.hidden = false;
  } finally {
    setLoading(false);
  }
}

document.querySelector("#mobile-calculate").addEventListener("click", calculateRoute);
document.querySelector("#desktop-calculate").addEventListener("click", calculateRoute);
document.querySelector("#return-choice").addEventListener("click", (event) => {
  const button = event.target.closest("[data-return]");
  if (!button) return;
  returnToOrigin = button.dataset.return === "true";
  document.querySelectorAll("#return-choice [data-return]").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", String(active));
  });
  bottomSummary.textContent = returnToOrigin ? "Ida e volta" : "Somente ida";
});
const settingsDialog = document.querySelector("#settings-dialog");

function renderNavigationPreference() {
  document.querySelectorAll("#navigation-choice [data-navigation]").forEach((button) => {
    const active = button.dataset.navigation === navigationPreference;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  });
}

document.querySelector("#settings-button").addEventListener("click", () => {
  renderNavigationPreference();
  if (!settingsDialog.open) settingsDialog.showModal();
});
document.querySelector("#close-settings").addEventListener("click", () => settingsDialog.close());
settingsDialog.addEventListener("click", (event) => {
  if (event.target === settingsDialog) settingsDialog.close();
});
document.querySelector("#navigation-choice").addEventListener("click", (event) => {
  const button = event.target.closest("[data-navigation]");
  if (!button) return;
  navigationPreference = button.dataset.navigation;
  try { localStorage.setItem("volta-certa-navigation", navigationPreference); } catch {}
  renderNavigationPreference();
  bottomSummary.textContent = navigationPreference === "maps" ? "Google Maps" : "Waze";
  setTimeout(() => settingsDialog.close(), 180);
});
renderNavigationPreference();
resultElement.addEventListener("click", (event) => {
  if (event.target.closest(".close-result")) resultElement.hidden = true;
});
setupAutocomplete(document.querySelector("#origin"), "origin");
setupAutocomplete(document.querySelector("#new-stop"), "new");
document.querySelector("#origin").addEventListener("focus", requestDeviceLocation);
document.querySelector("#origin").addEventListener("focus", (event) => showFrequentOrigins(event.target));
renderStops();
requestDeviceLocation();

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
