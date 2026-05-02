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
    const grouped = day.events.reduce((accumulator, eventItem) => {
      const key = `${eventItem.venueId}|${eventItem.venueName}|${eventItem.website}`;
      if (!accumulator.has(key)) {
        accumulator.set(key, {
          venueId: eventItem.venueId,
          venueName: eventItem.venueName,
          website: eventItem.website,
          items: []
        });
      }
      accumulator.get(key).items.push(eventItem);
      return accumulator;
    }, new Map());

    const parseTimeToMinutes = (timeText) => {
      const match = String(timeText || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s?(AM|PM)$/i);
      if (!match) {
        return Number.POSITIVE_INFINITY;
      }
      let hour = Number(match[1]) % 12;
      const minute = Number(match[2] || 0);
      if ((match[3] || "").toUpperCase() === "PM") {
        hour += 12;
      }
      return hour * 60 + minute;
    };

    const venueGroups = [...grouped.values()]
      .map((group) => {
        group.items.sort(
          (first, second) =>
            parseTimeToMinutes(first.timeText) - parseTimeToMinutes(second.timeText) ||
            first.title.localeCompare(second.title)
        );
        const earliest = group.items.reduce(
          (currentMin, item) => Math.min(currentMin, parseTimeToMinutes(item.timeText)),
          Number.POSITIVE_INFINITY
        );
        return { ...group, earliest };
      })
      .sort((first, second) => first.earliest - second.earliest || first.venueName.localeCompare(second.venueName));

    const eventItems = venueGroups
      .map((group) => {
        const websiteDomain = new URL(group.website).hostname.replace(/^www\./, "");
        const logoUrl = `https://www.google.com/s2/favicons?domain=${websiteDomain}&sz=64`;
        const forceFallbackLogo = group.venueId === "burren-backroom";
        const initials = group.venueName
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0] || "")
          .join("");
        const itemMarkup = group.items
          .map(
            (item) => `
              <li class="calendar-event" data-venue-id="${item.venueId}">
                <div class="calendar-event-text">
                  <p class="calendar-event-title">${item.title}</p>
                  <p class="calendar-event-meta">${item.timeText || "Time TBA"}</p>
                </div>
              </li>
            `
          )
          .join("");
        return `
          <section class="venue-group">
            <div class="venue-group-head" data-venue-id="${group.venueId}">
              <img class="venue-logo${forceFallbackLogo ? " hidden-logo" : ""}" src="${logoUrl}" alt="${group.venueName} logo" loading="lazy" />
              <span class="venue-logo-fallback${forceFallbackLogo ? " force-visible" : ""}" aria-hidden="true">${group.venueId === "burren-backroom" ? "B" : initials}</span>
              <p class="venue-group-title">${group.venueName}</p>
            </div>
            <ul class="calendar-venue-events">${itemMarkup}</ul>
          </section>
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

    dayCard.querySelectorAll(".venue-group-head, .calendar-event").forEach((eventEl) => {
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
