const map = L.map("map").setView([42.3601, -71.0589], 11);
const statusEl = document.querySelector("#tonight-status");
const tonightListEl = document.querySelector("#tonight-list");
const refreshButton = document.querySelector("#refresh-tonight");
const toggleMapButton = document.querySelector("#toggle-map");
const mapEl = document.querySelector("#map");
const markerByVenueId = new Map();

L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap &copy; CARTO"
}).addTo(map);

function createPopupMarkup(venue) {
  return `
    <div class="popup-title">${venue.name}</div>
    <div>${venue.city}, MA</div>
    <a class="popup-link" href="${venue.website}" target="_blank" rel="noopener noreferrer">
      Website
    </a>
  `;
}

function renderTonightCards(results) {
  if (!Array.isArray(results)) {
    tonightListEl.innerHTML = "<p class='muted-note'>No schedule data available.</p>";
    return;
  }
  tonightListEl.innerHTML = "";

  results.forEach((day) => {
    const dayCard = document.createElement("article");
    dayCard.className = "day-card";
    const emptyState = "<p class='muted-note'>No clearly dated events found.</p>";
    const eventItems = day.events
      .map((eventItem) => {
        const websiteDomain = new URL(eventItem.website).hostname.replace(/^www\./, "");
        const logoUrl = `https://www.google.com/s2/favicons?domain=${websiteDomain}&sz=64`;
        const forceFallbackLogo = eventItem.venueId === "burren-backroom";
        const initials = eventItem.venueName
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0] || "")
          .join("");
        return `
          <li class="calendar-event" data-venue-id="${eventItem.venueId}">
            <img class="venue-logo${forceFallbackLogo ? " hidden-logo" : ""}" src="${logoUrl}" alt="${eventItem.venueName} logo" loading="lazy" />
            <span class="venue-logo-fallback${forceFallbackLogo ? " force-visible" : ""}" aria-hidden="true">${eventItem.venueId === "burren-backroom" ? "B" : initials}</span>
            <div class="calendar-event-text">
              <p class="calendar-event-title">${eventItem.title}</p>
              <p class="calendar-event-meta">${eventItem.venueName}${eventItem.timeText ? ` · ${eventItem.timeText}` : ""}</p>
            </div>
          </li>
        `;
      })
      .join("");

    dayCard.innerHTML = `
      <div class="day-card-head">
        <h3>${day.label}</h3>
      </div>
      ${day.events.length ? `<ul class="calendar-list">${eventItems}</ul>` : emptyState}
    `;

    dayCard.querySelectorAll(".venue-logo").forEach((logoEl) => {
      const fallbackEl = logoEl.nextElementSibling;
      if (!logoEl.classList.contains("hidden-logo")) {
        fallbackEl.style.display = "none";
      } else {
        fallbackEl.style.display = "inline-flex";
      }
      logoEl.addEventListener("error", () => {
        logoEl.style.display = "none";
        fallbackEl.style.display = "inline-flex";
      });
    });

    dayCard.querySelectorAll(".calendar-event").forEach((eventEl) => {
      eventEl.addEventListener("click", () => {
        const venueId = eventEl.getAttribute("data-venue-id");
        const marker = markerByVenueId.get(venueId);
        if (!marker) {
          return;
        }
        map.flyTo(marker.getLatLng(), 13, { duration: 0.75 });
        marker.openPopup();
      });
    });

    tonightListEl.appendChild(dayCard);
  });
}

async function loadTonight() {
  statusEl.textContent = "Loading latest venue updates...";
  refreshButton.disabled = true;
  try {
    const response = await fetch("/api/tonight");
    if (!response.ok) {
      throw new Error(`API request failed with ${response.status}`);
    }

    const payload = await response.json();
    renderTonightCards(payload.days);
    statusEl.textContent = `Updated at ${new Date(payload.generatedAt).toLocaleTimeString()}.`;
  } catch (error) {
    statusEl.textContent = "Could not load tonight updates. Try refresh in a moment.";
    console.error(error);
  } finally {
    refreshButton.disabled = false;
  }
}

async function init() {
  const venueResponse = await fetch("./venues.json");
  const venues = await venueResponse.json();

  venues.forEach((venue) => {
    const marker = L.marker([venue.lat, venue.lng]).addTo(map);
    marker.bindPopup(createPopupMarkup(venue));
    markerByVenueId.set(venue.id, marker);
  });

  await loadTonight();
}

refreshButton.addEventListener("click", loadTonight);
toggleMapButton.addEventListener("click", () => {
  const isCollapsed = mapEl.classList.toggle("is-collapsed");
  toggleMapButton.textContent = isCollapsed ? "Show map" : "Hide map";
  toggleMapButton.setAttribute("aria-expanded", String(!isCollapsed));
  if (!isCollapsed) {
    setTimeout(() => map.invalidateSize(), 60);
  }
});

init().catch((error) => {
  statusEl.textContent = "Could not initialize app.";
  console.error(error);
});
