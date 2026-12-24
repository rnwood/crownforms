import { useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  formatMapCoordinates,
  parseMapCoordinates,
  type FormMapCenter,
} from "@crownforms/core";
import type { FormGeocodeAdapter } from "./types";

export interface MapPickerConfig {
  center: FormMapCenter;
  zoom: number;
  height: number;
  step: number;
  geocodeLabel?: string;
}

export interface MapFieldControlProps {
  id: string;
  name?: string;
  fieldKey?: string;
  label: string;
  labelHidden?: boolean;
  hint?: string;
  hintId?: string;
  error?: string;
  errorId?: string;
  describedBy?: string;
  placeholder?: string;
  value: unknown;
  onChange: (value: string) => void;
  disabled?: boolean;
  config: MapPickerConfig;
  geocode?: FormGeocodeAdapter | null;
  autoComplete?: string;
}

const MAP_WIDTH = 100;
const MAP_HEIGHT = 100;

function clampLat(value: number): number {
  return Math.max(-90, Math.min(90, value));
}

function clampLng(value: number): number {
  return Math.max(-180, Math.min(180, value));
}

function mapSpans(zoom: number): { lat: number; lng: number } {
  const lat = 180 / 2 ** (Math.max(1, Math.min(20, zoom)) - 1);
  return { lat, lng: lat * 1.6 };
}

/**
 * Native accessible map field: a dependency-free coordinate picker with keyboard
 * movement, click-to-place, "Use my location" geolocation and an optional host
 * geocoding adapter. All failures fall back to manual `"latitude, longitude"`
 * entry, which remains a normal labelled text input.
 */
export function MapFieldControl({
  id,
  name,
  fieldKey,
  label,
  labelHidden = false,
  hint,
  hintId,
  error,
  errorId,
  describedBy,
  placeholder,
  value,
  onChange,
  disabled = false,
  config,
  geocode,
  autoComplete,
}: MapFieldControlProps) {
  const [status, setStatus] = useState<string>("");
  const [locating, setLocating] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const rawValue = typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
  const coords = parseMapCoordinates(rawValue);
  const displayCoords = coords ?? config.center;
  const spans = mapSpans(config.zoom);
  const bounds = {
    north: clampLat(config.center.lat + spans.lat / 2),
    south: clampLat(config.center.lat - spans.lat / 2),
    west: clampLng(config.center.lng - spans.lng / 2),
    east: clampLng(config.center.lng + spans.lng / 2),
  };
  const markerX = ((displayCoords.lng - bounds.west) / (bounds.east - bounds.west)) * MAP_WIDTH;
  const markerY = ((bounds.north - displayCoords.lat) / (bounds.north - bounds.south)) * MAP_HEIGHT;
  const markerVisible = markerX >= 0 && markerX <= MAP_WIDTH && markerY >= 0 && markerY <= MAP_HEIGHT;
  const instructionsId = `${id}-map-instructions`;
  const statusId = `${id}-map-status`;
  const effectiveHintId = hintId ?? instructionsId;
  const defaultHint = "Enter coordinates as latitude, longitude (for example 53.0, -2.0).";
  const mapInstructions =
    "Click the map or use the arrow keys to move the marker; hold Shift for larger steps and press Home to reset.";
  const combinedDescribedBy =
    [...new Set([describedBy, effectiveHintId, instructionsId, statusId].filter(Boolean))].join(" ") || undefined;

  const setCoordinates = (center: FormMapCenter, message?: string): void => {
    onChange(formatMapCoordinates(center, 6));
    if (message) setStatus(message);
  };

  const handleMapPointer = (event: PointerEvent<SVGSVGElement>): void => {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const lat = clampLat(bounds.north - y * (bounds.north - bounds.south));
    const lng = clampLng(bounds.west + x * (bounds.east - bounds.west));
    setCoordinates({ lat, lng }, `Location set to ${formatMapCoordinates({ lat, lng }, 6)}.`);
  };

  const handleMapKeyDown = (event: KeyboardEvent<SVGSVGElement>): void => {
    if (disabled) return;
    const delta = config.step * (event.shiftKey ? 10 : 1);
    let next: FormMapCenter | undefined;
    if (event.key === "ArrowUp") next = { lat: clampLat(displayCoords.lat + delta), lng: displayCoords.lng };
    else if (event.key === "ArrowDown") next = { lat: clampLat(displayCoords.lat - delta), lng: displayCoords.lng };
    else if (event.key === "ArrowRight") next = { lat: displayCoords.lat, lng: clampLng(displayCoords.lng + delta) };
    else if (event.key === "ArrowLeft") next = { lat: displayCoords.lat, lng: clampLng(displayCoords.lng - delta) };
    else if (event.key === "Home") next = { ...config.center };
    if (!next) return;
    event.preventDefault();
    setCoordinates(next, `Location set to ${formatMapCoordinates(next, 6)}.`);
  };

  const useMyLocation = (): void => {
    if (disabled) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("Location is unavailable in this browser. Enter coordinates or search for an address.");
      return;
    }
    setLocating(true);
    setStatus("Finding your location.");
    try {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setLocating(false);
          const next = {
            lat: clampLat(position.coords.latitude),
            lng: clampLng(position.coords.longitude),
          };
          setCoordinates(next, `Location set to ${formatMapCoordinates(next, 6)}.`);
        },
        () => {
          setLocating(false);
          setStatus("Location could not be detected. Enter coordinates or search for an address.");
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
      );
    } catch {
      setLocating(false);
      setStatus("Location is unavailable in this browser. Enter coordinates or search for an address.");
    }
  };

  const findAddress = async (): Promise<void> => {
    if (disabled) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setStatus("Enter an address or postcode to search.");
      return;
    }
    if (!geocode) {
      setStatus("Address search is unavailable. Enter coordinates or use the map.");
      return;
    }
    setSearching(true);
    setStatus("Searching for the address.");
    try {
      const results = await geocode(trimmed);
      const first = results.find(
        (result) =>
          Number.isFinite(result.lat) &&
          Number.isFinite(result.lng) &&
          result.lat >= -90 &&
          result.lat <= 90 &&
          result.lng >= -180 &&
          result.lng <= 180,
      );
      setSearching(false);
      if (!first) {
        setStatus(`No location found for "${trimmed}". Enter coordinates or use the map.`);
        return;
      }
      const next = { lat: first.lat, lng: first.lng };
      setCoordinates(next, `Location set from address search: ${first.label ?? formatMapCoordinates(next, 6)}.`);
    } catch {
      setSearching(false);
      setStatus("Address search is unavailable. Enter coordinates or use the map.");
    }
  };

  return (
    <div
      className={`govuk-form-group${error ? " govuk-form-group--error" : ""} cf-form-field cf-map-field`}
      data-field-key={fieldKey}
    >
      <label className={`govuk-label${labelHidden ? " govuk-visually-hidden" : ""}`} htmlFor={id} id={`${id}-label`}>
        {label}
      </label>
      <div className="govuk-hint" id={effectiveHintId}>
        {hint ?? defaultHint}
      </div>
      <p className="govuk-hint cf-map__instructions" id={instructionsId}>
        {mapInstructions}
      </p>
      {error ? (
        <p className="govuk-error-message" id={errorId}>
          <span className="govuk-visually-hidden">Error:</span> {error}
        </p>
      ) : null}
      <div className="cf-map" role="group" aria-label={`${label} map picker`}>
        <svg
          className="cf-map__viewport"
          viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
          preserveAspectRatio="none"
          style={{ height: `${config.height}px` }}
          role="application"
          tabIndex={disabled ? -1 : 0}
          aria-label={`Interactive map for ${label}. Use arrow keys to move the location marker and Shift for larger steps; press Home to reset.`}
          aria-describedby={combinedDescribedBy}
          onPointerDown={handleMapPointer}
          onKeyDown={handleMapKeyDown}
        >
          <rect x="0" y="0" width={MAP_WIDTH} height={MAP_HEIGHT} className="cf-map__surface" />
          {Array.from({ length: 9 }, (_value, index) => {
            const position = (index + 1) * 10;
            return (
              <g key={position} className="cf-map__grid" aria-hidden="true">
                <line x1={position} y1="0" x2={position} y2={MAP_HEIGHT} />
                <line x1="0" y1={position} x2={MAP_WIDTH} y2={position} />
              </g>
            );
          })}
          {markerVisible ? (
            <g className="cf-map__marker" aria-hidden="true">
              <circle cx={markerX} cy={markerY} r="3.2" />
              <circle cx={markerX} cy={markerY} r="1.1" className="cf-map__marker-dot" />
            </g>
          ) : null}
        </svg>
        <div className="cf-map__readout">
          <span className="govuk-hint">
            {coords
              ? `Selected location: ${formatMapCoordinates(coords, 6)}`
              : "No location selected. Click the map, use your location, search for an address or enter coordinates."}
          </span>
          <span className="govuk-hint">
            Area shown: {bounds.south.toFixed(3)}, {bounds.west.toFixed(3)} to {bounds.north.toFixed(3)},{" "}
            {bounds.east.toFixed(3)}
          </span>
        </div>
        <div className="cf-map__controls">
          <button
            type="button"
            className="govuk-button govuk-button--secondary cf-map__button"
            onClick={useMyLocation}
            disabled={disabled || locating}
          >
            {locating ? "Finding location." : "Use my location"}
          </button>
          <div className="cf-map__search">
            <label className="govuk-label govuk-label--s" htmlFor={`${id}-geocode`}>
              {config.geocodeLabel ?? "Search for an address or postcode"}
            </label>
            <div className="cf-map__search-row">
              <input
                className="govuk-input cf-map__search-input"
                id={`${id}-geocode`}
                type="search"
                value={query}
                disabled={disabled || searching}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void findAddress();
                  }
                }}
              />
              <button
                type="button"
                className="govuk-button govuk-button--secondary cf-map__button"
                onClick={() => void findAddress()}
                disabled={disabled || searching}
              >
                {searching ? "Searching." : "Find location"}
              </button>
            </div>
          </div>
        </div>
        <p className="govuk-hint cf-map__status" id={statusId} role="status" aria-live="polite">
          {status}
        </p>
        <label className={`govuk-label govuk-label--s${labelHidden ? " govuk-visually-hidden" : ""}`} htmlFor={id}>
          Latitude, longitude
        </label>
        <input
          className={`govuk-input cf-map__coordinates${error ? " govuk-input--error" : ""}`}
          id={id}
          name={name}
          type="text"
          inputMode="text"
          value={rawValue}
          placeholder={placeholder ?? "latitude, longitude"}
          disabled={disabled}
          aria-describedby={combinedDescribedBy}
          aria-invalid={error ? true : undefined}
          autoComplete={autoComplete}
          onChange={(event) => {
            onChange(event.currentTarget.value);
            setStatus("");
          }}
        />
      </div>
    </div>
  );
}

