/**
 * Minimal ambient declarations for the parts of the Google Maps JavaScript API this app uses.
 * The API is loaded at runtime by google.ts; libraries returned by importLibrary() are untyped
 * here on purpose (swap in @types/google.maps if full typing is ever wanted).
 */
declare namespace google.maps {
  interface LatLngLiteral { lat: number; lng: number }

  class LatLngBounds {
    constructor();
    extend(point: LatLngLiteral): this;
    contains(point: LatLngLiteral): boolean;
  }

  class Polyline {
    constructor(options: object);
    setMap(map: object | null): void;
  }

  const ControlPosition: {
    LEFT_TOP: number;
    TOP_CENTER: number;
    TOP_LEFT: number;
  };
  const MapTypeControlStyle: { HORIZONTAL_BAR: number };
  const RenderingType: { VECTOR: string };

  const event: {
    addListenerOnce(instance: object, name: string, handler: () => void): void;
    trigger(instance: object, name: string): void;
  };

  function importLibrary(name: string): Promise<any>;
}

declare module "https://cdn.jsdelivr.net/npm/@googlemaps/markerclusterer@2.6.2/+esm" {
  export class MarkerClusterer {
    constructor(options: object);
    clearMarkers(noDraw?: boolean): void;
    addMarkers(markers: object[], noDraw?: boolean): void;
  }
}

interface Window {
  APP_CONFIG?: { googleMapsApiKey?: string; googleMapId?: string };
  __gmapsReady?: () => void;
  gm_authFailure?: () => void;
}

interface WindowEventMap {
  "gmaps-auth-failed": CustomEvent<{ url: string }>;
}
