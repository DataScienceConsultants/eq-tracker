/* EQ Tracker dashboard: shared map for all four USGS time ranges. */
(() => {
  "use strict";
  const FEEDS = new Set(["all_hour", "all_day", "all_week", "significant_month"]);
  const feed = document.body.dataset.feed;
  const status = document.getElementById("feed-status");
  const statusText = document.getElementById("feed-status-text");
  const refreshBtn = document.getElementById("refresh-feed");
  const countEl = document.getElementById("event-count");
  const magnitudeEl = document.getElementById("largest-mag");
  const placeEl = document.getElementById("largest-place");
  const updatedEl = document.getElementById("feed-updated");
  const mapEl = document.getElementById("map");
  const bins = [
    { max: 1, color: "#4b9d9b", label: "≤ 1" },
    { max: 2, color: "#71a856", label: "1–2" },
    { max: 3, color: "#e1b341", label: "2–3" },
    { max: 4, color: "#ed8838", label: "3–4" },
    { max: 5, color: "#d85736", label: "4–5" },
    { max: Infinity, color: "#a42641", label: "> 5" }
  ];
  let map, earthquakeLayer, userLayer, locationButton, hasData = false, busy = false;

  function updateStatus(state, label) {
    status.dataset.state = state;
    statusText.textContent = label;
  }

  function magnitudeOf(feature) {
    const value = feature?.properties?.mag;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function markerColor(magnitude) {
    return (bins.find(bin => (magnitude ?? 0) <= bin.max) || bins[bins.length - 1]).color;
  }

  function markerRadius(magnitude) {
    return Math.max(2.8, Math.min(13, 3 + (magnitude ?? 0) * 1.25));
  }

  function validFeature(feature) {
    const coordinates = feature?.geometry?.coordinates;
    return feature?.geometry?.type === "Point" && Array.isArray(coordinates)
      && Number.isFinite(coordinates[0]) && Number.isFinite(coordinates[1])
      && Math.abs(coordinates[0]) <= 180 && Math.abs(coordinates[1]) <= 90;
  }

  function appendText(container, tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    container.appendChild(element);
    return element;
  }

  function dateText(timestamp) {
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "Unavailable";
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return "Unavailable";
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function createPopup(feature) {
    const properties = feature.properties || {};
    const popup = document.createElement("div");
    popup.className = "eq-popup";
    const mag = magnitudeOf(feature);
    appendText(popup, "strong", mag === null ? "Magnitude unavailable" : "Magnitude " + mag.toFixed(2));
    appendText(popup, "div", properties.place || "Unknown location", "popup-location");
    appendText(popup, "p", dateText(properties.time) + " (local time)");
    const depth = feature.geometry.coordinates[2];
    if (Number.isFinite(depth)) appendText(popup, "p", "Depth: " + depth.toFixed(1) + " km");
    try {
      const url = new URL(properties.url);
      if (url.protocol === "https:" && url.hostname === "earthquake.usgs.gov") {
        const link = appendText(popup, "a", "USGS event details");
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
    } catch (_) { /* An event without a valid details URL is still shown. */ }
    return popup;
  }

  function createLegend() {
    const legend = L.control({ position: "bottomright" });
    legend.onAdd = () => {
      const element = L.DomUtil.create("div", "map-legend");
      appendText(element, "strong", "Magnitude");
      for (const bin of bins) {
        const item = appendText(element, "div", "", "legend-item");
        const swatch = appendText(item, "span", "", "legend-dot");
        swatch.style.backgroundColor = bin.color;
        swatch.setAttribute("aria-hidden", "true");
        appendText(item, "span", bin.label);
      }
      L.DomEvent.disableClickPropagation(element);
      return element;
    };
    legend.addTo(map);
  }

  function displayLocation(position) {
    const { latitude, longitude, accuracy } = position.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    if (userLayer) map.removeLayer(userLayer);
    const accuracyRadius = Number.isFinite(accuracy) ? Math.max(0, accuracy) : 0;
    const popup = document.createElement("div");
    popup.className = "eq-popup";
    appendText(popup, "strong", "Your location");
    appendText(popup, "p", "Accuracy: ±" + Math.round(accuracyRadius) + " m");
    userLayer = L.layerGroup([
      L.circle([latitude, longitude], { radius: accuracyRadius, color: "#2274c4", fillColor: "#2274c4", fillOpacity: .1, weight: 2 }),
      L.circleMarker([latitude, longitude], { radius: 8, color: "#fff", fillColor: "#2274c4", fillOpacity: 1, weight: 2 }).bindPopup(popup)
    ]).addTo(map);
    map.setView([latitude, longitude], 10);
  }

  function locateUser(requested = true) {
    if (!navigator.geolocation) {
      if (requested) alert("Location is not available in this browser.");
      return;
    }
    if (locationButton) {
      locationButton.disabled = true;
      locationButton.lastChild.textContent = "Locating…";
    }
    const reset = () => {
      if (!locationButton) return;
      locationButton.disabled = false;
      locationButton.lastChild.textContent = "My location";
    };
    navigator.geolocation.getCurrentPosition(
      position => { displayLocation(position); reset(); },
      () => {
        reset();
        if (requested) alert("Unable to find your location. Please check your browser's location permission and try again.");
      },
      { enableHighAccuracy: requested, timeout: 10000, maximumAge: 30000 }
    );
  }

  function addLocationControl() {
    const control = L.control({ position: "topleft" });
    control.onAdd = () => {
      const container = L.DomUtil.create("div", "leaflet-control-locate-container");
      locationButton = document.createElement("button");
      locationButton.type = "button";
      locationButton.title = "Find my location";
      const icon = appendText(locationButton, "span", "⌾", "loc-icon");
      icon.setAttribute("aria-hidden", "true");
      appendText(locationButton, "span", "My location");
      locationButton.addEventListener("click", () => locateUser(true));
      container.appendChild(locationButton);
      L.DomEvent.disableClickPropagation(container);
      return container;
    };
    control.addTo(map);
  }

  function setupMap() {
    const street = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    });
    const satellite = L.tileLayer("https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}", {
      attribution: "© USGS", maxZoom: 19
    });
    const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      attribution: '© <a href="https://opentopomap.org">OpenTopoMap</a>', maxZoom: 19, maxNativeZoom: 17
    });
    earthquakeLayer = L.geoJSON([], {
      pointToLayer: (feature, latlng) => {
        const mag = magnitudeOf(feature);
        return L.circleMarker(latlng, {
          radius: markerRadius(mag),
          fillColor: markerColor(mag),
          fillOpacity: .86,
          color: "#fff",
          weight: .75,
          opacity: .85
        });
      },
      onEachFeature: (feature, layer) => layer.bindPopup(() => createPopup(feature))
    });
    map = L.map("map", {
      center: [20, 0],
      zoom: window.innerWidth < 700 ? 1 : 2,
      minZoom: 1,
      maxZoom: 19,
      layers: [street, earthquakeLayer],
      worldCopyJump: true
    });
    L.control.layers({ "Street Map": street, "Satellite": satellite, "Topographic": topo },
      { "Earthquakes": earthquakeLayer }, { collapsed: false }).addTo(map);
    createLegend();
    addLocationControl();
    // Keep auto-location for users who already granted permission; do not prompt on page load.
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "geolocation" }).then(result => {
        if (result.state === "granted") locateUser(false);
      }).catch(() => {});
    }
  }

  function showSummary(features, metadata) {
    countEl.textContent = features.length.toLocaleString();
    let strongest = null;
    for (const feature of features) {
      const mag = magnitudeOf(feature);
      if (mag !== null && (strongest === null || mag > magnitudeOf(strongest))) strongest = feature;
    }
    magnitudeEl.textContent = strongest ? magnitudeOf(strongest).toFixed(1) : "—";
    const place = strongest?.properties?.place || (features.length === 0 ? "No events in this range" : "Magnitude unavailable");
    placeEl.textContent = place;
    placeEl.title = place;
    updatedEl.textContent = dateText(metadata?.generated);
  }

  async function loadEarthquakes() {
    if (busy) return;
    busy = true;
    refreshBtn.disabled = true;
    updateStatus("loading", hasData ? "Refreshing USGS feed…" : "Connecting to USGS…");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/" + feed + ".geojson",
        { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("USGS responded with status " + response.status);
      const data = await response.json();
      if (!Array.isArray(data.features)) throw new Error("Invalid USGS earthquake feed");
      const features = data.features.filter(validFeature);
      earthquakeLayer.clearLayers().addData(features);
      showSummary(features, data.metadata);
      hasData = true;
      updateStatus("ok", "USGS feed loaded");
      console.info("EQ Tracker loaded " + features.length + " earthquakes (" + feed + ")");
    } catch (error) {
      console.error("Could not load USGS earthquakes:", error);
      updateStatus("error", hasData ? "Refresh failed — showing previous data" : "USGS feed unavailable");
      if (!hasData) {
        countEl.textContent = "—";
        magnitudeEl.textContent = "—";
        placeEl.textContent = "Use Refresh to retry";
        updatedEl.textContent = "—";
      }
    } finally {
      clearTimeout(timeout);
      refreshBtn.disabled = false;
      busy = false;
    }
  }

  if (!FEEDS.has(feed) || !window.L) {
    updateStatus("error", "Map could not load");
    mapEl.textContent = "The map service is unavailable. Please reload the page to try again.";
    refreshBtn.addEventListener("click", () => location.reload());
    return;
  }
  try {
    setupMap();
    refreshBtn.addEventListener("click", loadEarthquakes);
    loadEarthquakes();
  } catch (error) {
    console.error("EQ Tracker map initialization failed:", error);
    updateStatus("error", "Map could not load");
    mapEl.textContent = "The map service is unavailable. Please reload the page to try again.";
  }
})();
