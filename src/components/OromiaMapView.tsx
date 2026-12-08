import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Download,
  Layers,
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  ZoomIn,
  ZoomOut,
  Compass,
} from 'lucide-react';
import type {
  GeoJSONFeatureCollection,
  LocationUnit,
  ModuleCode,
  OperationalRecord,
  UserAccount,
} from '../types/bqqu';
import { filterReadableRecords, getRoleProfile } from '../lib/permissions';
import { MODULE_METADATA, escapeHtml, toCsvString, triggerFileDownload } from '../lib/validation';

interface OromiaMapViewProps {
  locations: LocationUnit[];
  geoJsonBoundaries: GeoJSONFeatureCollection;
  records: OperationalRecord[];
  currentUser: UserAccount;
  selectedLocationId?: string;
  onSelectLocation?: (locationId: string) => void;
  heightClass?: string;
  compact?: boolean;
}

interface MapHotspotPoint {
  id: string;
  title: string;
  module: ModuleCode;
  locationId: string;
  locationName: string;
  lat: number;
  lng: number;
  coordinateSource: 'VERIFIED_GPS' | 'CENTROID_ESTIMATED';
  status: string;
  reportingPeriod: string;
}

export const OromiaMapView: React.FC<OromiaMapViewProps> = ({
  locations,
  geoJsonBoundaries,
  records,
  currentUser,
  selectedLocationId,
  onSelectLocation,
  heightClass = 'h-[460px]',
  compact = false,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const geoLayerRef = useRef<L.LayerGroup | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const gridLayerRef = useRef<L.GridLayer | null>(null);

  const [activeLocId, setActiveLocId] = useState<string>(selectedLocationId || 'loc-oromia');
  const [searchQuery, setSearchQuery] = useState('');
  const [moduleFilter, setModuleFilter] = useState<string>('ALL');
  const [periodFilter, setPeriodFilter] = useState<string>('ALL');
  const [showBoundaries, setShowBoundaries] = useState(true);
  const [showVerifiedGps, setShowVerifiedGps] = useState(true);
  const [showEstimatedCentroids, setShowEstimatedCentroids] = useState(true);
  const [showAdminPoints, setShowAdminPoints] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [clusterMarkers, setClusterMarkers] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(6);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    if (selectedLocationId) {
      setActiveLocId(selectedLocationId);
      const target = locations.find((l) => l.id === selectedLocationId);
      if (
        mapInstanceRef.current &&
        target &&
        typeof target.latitude === 'number' &&
        typeof target.longitude === 'number'
      ) {
        const targetZoom =
          target.level === 'REGION'
            ? 6
            : target.level === 'ZONE'
              ? 8
              : target.level === 'WOREDA'
                ? 10
                : 12;
        mapInstanceRef.current.setView([target.latitude, target.longitude], targetZoom, {
          animate: true,
        });
      }
    }
  }, [selectedLocationId, locations]);

  const locMap = useMemo(() => new Map(locations.map((l) => [l.id, l])), [locations]);
  const selectedUnit = locMap.get(activeLocId) || locMap.get('loc-oromia') || locations[0];

  // Breadcrumb path up hierarchy
  const breadcrumb = useMemo(() => {
    const chain: LocationUnit[] = [];
    let cur: LocationUnit | undefined = selectedUnit;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? locMap.get(cur.parentId) : undefined;
    }
    return chain;
  }, [selectedUnit, locMap]);

  const childUnits = useMemo(
    () =>
      locations
        .filter((l) => l.parentId === selectedUnit?.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [locations, selectedUnit]
  );

  // Strictly redact confidential M15 & HR records from GIS map overlays and CSV summaries
  const authorizedRecords = useMemo(
    () =>
      filterReadableRecords(currentUser, records, locations, true).filter(
        (r) => r.module !== 'M15' && r.confidentiality !== 'CONFIDENTIAL_M15' && r.confidentiality !== 'CONFIDENTIAL_HR'
      ),
    [currentUser, records, locations]
  );

  const availablePeriods = useMemo(
    () => Array.from(new Set(authorizedRecords.map((r) => r.reportingPeriod))).sort(),
    [authorizedRecords]
  );

  // Collect all descendant location IDs under selectedUnit
  const descendantIds = useMemo(() => {
    if (!selectedUnit || selectedUnit.level === 'REGION') {
      return new Set(locations.map((l) => l.id));
    }
    const set = new Set<string>([selectedUnit.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const l of locations) {
        if (l.parentId && set.has(l.parentId) && !set.has(l.id)) {
          set.add(l.id);
          changed = true;
        }
      }
    }
    return set;
  }, [selectedUnit, locations]);

  const filteredRecords = useMemo(() => {
    return authorizedRecords.filter((r) => {
      if (!descendantIds.has(r.locationId)) return false;
      if (moduleFilter !== 'ALL' && r.module !== moduleFilter) return false;
      if (periodFilter !== 'ALL' && r.reportingPeriod !== periodFilter) return false;
      return true;
    });
  }, [authorizedRecords, descendantIds, moduleFilter, periodFilter]);

  const hotspots = useMemo<MapHotspotPoint[]>(() => {
    const pts: MapHotspotPoint[] = [];
    for (const r of filteredRecords) {
      const unit = locMap.get(r.locationId);
      const hasExactGps =
        typeof r.latitude === 'number' &&
        typeof r.longitude === 'number' &&
        r.coordinateSource === 'VERIFIED_GPS';
      const lat = hasExactGps ? r.latitude! : unit?.latitude;
      const lng = hasExactGps ? r.longitude! : unit?.longitude;
      if (typeof lat !== 'number' || typeof lng !== 'number') continue;

      const source: 'VERIFIED_GPS' | 'CENTROID_ESTIMATED' = hasExactGps
        ? 'VERIFIED_GPS'
        : 'CENTROID_ESTIMATED';

      if (source === 'VERIFIED_GPS' && !showVerifiedGps) continue;
      if (source === 'CENTROID_ESTIMATED' && !showEstimatedCentroids) continue;

      pts.push({
        id: r.id,
        title: r.title,
        module: r.module,
        locationId: r.locationId,
        locationName: unit?.name || r.locationId,
        lat,
        lng,
        coordinateSource: source,
        status: r.status,
        reportingPeriod: r.reportingPeriod,
      });
    }
    return pts;
  }, [filteredRecords, locMap, showVerifiedGps, showEstimatedCentroids]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return locations
      .filter(
        (l) =>
          l.name.toLowerCase().includes(q) ||
          (l.afaanOromoName || '').toLowerCase().includes(q) ||
          (l.officialCode || l.code).toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [locations, searchQuery]);

  // Initialize Leaflet Offline Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [7.6, 38.8],
      zoom: 6,
      minZoom: 5,
      maxZoom: 14,
      zoomControl: false,
      attributionControl: false,
    });

    // Offline Coordinate Graticule Layer (no external HTTP tiles)
    const OfflineGraticuleLayer = L.GridLayer.extend({
      createTile: function (coords: L.Coords) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#f8fafc';
          ctx.fillRect(0, 0, size.x, size.y);
          ctx.strokeStyle = '#e2e8f0';
          ctx.lineWidth = 1;
          ctx.strokeRect(0, 0, size.x, size.y);
          ctx.fillStyle = '#94a3b8';
          ctx.font = '10px monospace';
          ctx.fillText(`z${coords.z} · ${coords.x},${coords.y}`, 6, 14);
        }
        return tile;
      },
    });

    const graticule = new (OfflineGraticuleLayer as unknown as new () => L.GridLayer)();
    graticule.addTo(map);
    gridLayerRef.current = graticule;

    const geoGroup = L.layerGroup().addTo(map);
    const markerGroup = L.layerGroup().addTo(map);
    geoLayerRef.current = geoGroup;
    markerLayerRef.current = markerGroup;

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

    mapInstanceRef.current = map;
    setMapReady(true);

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      geoLayerRef.current = null;
      markerLayerRef.current = null;
      gridLayerRef.current = null;
    };
  }, []);

  // Toggle offline coordinate grid visibility
  useEffect(() => {
    const map = mapInstanceRef.current;
    const grid = gridLayerRef.current;
    if (!map || !grid) return;
    if (showGrid && !map.hasLayer(grid)) grid.addTo(map);
    if (!showGrid && map.hasLayer(grid)) map.removeLayer(grid);
  }, [showGrid]);

  // Render GeoJSON boundaries + Admin nodes + Hotspots
  useEffect(() => {
    const map = mapInstanceRef.current;
    const geoGroup = geoLayerRef.current;
    const markerGroup = markerLayerRef.current;
    if (!map || !geoGroup || !markerGroup) return;

    geoGroup.clearLayers();
    markerGroup.clearLayers();

    if (showBoundaries && geoJsonBoundaries.features.length > 0) {
      const geoLayer = L.geoJSON(geoJsonBoundaries as unknown as GeoJSON.GeoJsonObject, {
        style: (feature) => {
          const fid = feature?.properties?.id;
          const level = feature?.properties?.level;
          const isSelected = fid === selectedUnit?.id || fid === selectedUnit?.zoneId;
          if (level === 'REGION') {
            return {
              color: '#0F2942',
              weight: 2,
              dashArray: '6 4',
              fillColor: '#e2e8f0',
              fillOpacity: 0.16,
            };
          }
          return {
            color: isSelected ? '#15803D' : '#1e3a5f',
            weight: isSelected ? 2.5 : 1.2,
            fillColor: isSelected ? '#22c55e' : '#3b82f6',
            fillOpacity: isSelected ? 0.25 : 0.08,
          };
        },
        onEachFeature: (feature, layer) => {
          const fid = feature?.properties?.id;
          const fname = feature?.properties?.name || 'Oromia Unit';
          const fcode = feature?.properties?.officialCode || feature?.properties?.code || '';
          const bQuality = String(feature?.properties?.boundaryQuality || 'SIMPLIFIED_POLYGON');
          const bLabel =
            bQuality === 'OFFICIAL_POLYGON' ? 'Official Survey Boundary' : 'Illustrative Boundary Envelope (Simplified)';
          const recCount = authorizedRecords.filter(
            (r) => r.zoneId === fid || r.locationId === fid || r.regionId === fid
          ).length;

          layer.bindTooltip(
            `<div style="font-size:11px;"><strong>${escapeHtml(fname)}</strong><br/>Code: ${escapeHtml(fcode)} · Records: ${escapeHtml(recCount)}<br/><span style="color:#64748b;">${escapeHtml(bLabel)}</span></div>`,
            { sticky: true }
          );
          layer.on('click', () => {
            if (fid) {
              setActiveLocId(fid);
              onSelectLocation?.(fid);
            }
          });
        },
      });
      geoLayer.addTo(geoGroup);
    }

    // Administrative Unit Centroid Nodes (progressively detailed by selected level & zoom)
    if (showAdminPoints) {
      const visibleAdminUnits = locations.filter((l) => {
        if (typeof l.latitude !== 'number' || typeof l.longitude !== 'number') return false;
        if (l.level === 'ZONE') return true;
        if (l.level === 'WOREDA') {
          if (selectedUnit?.level === 'ZONE' && l.parentId === selectedUnit.id) return true;
          if ((selectedUnit?.level === 'WOREDA' || selectedUnit?.level === 'KEBELE') && l.id === (selectedUnit.woredaId || selectedUnit.id)) return true;
          return zoomLevel >= 8 && descendantIds.has(l.id);
        }
        if (l.level === 'KEBELE') {
          if (selectedUnit?.level === 'WOREDA' && l.parentId === selectedUnit.id) return true;
          if (selectedUnit?.level === 'KEBELE' && l.parentId === selectedUnit.parentId) return true;
          return zoomLevel >= 10 && descendantIds.has(l.id);
        }
        return false;
      });

      for (const u of visibleAdminUnits) {
        const isSel = u.id === selectedUnit?.id;
        const marker = L.circleMarker([u.latitude!, u.longitude!], {
          radius: isSel ? 8 : u.level === 'ZONE' ? 5.5 : 4,
          color: isSel ? '#0F2942' : '#475569',
          weight: isSel ? 2.5 : 1,
          fillColor:
            u.verificationStatus === 'UNVERIFIED'
              ? '#f59e0b'
              : u.level === 'ZONE'
                ? '#0F2942'
                : '#64748b',
          fillOpacity: 0.75,
        });
        marker.bindPopup(
          `<div style="font-size:12px;line-height:1.4;">
            <strong>${escapeHtml(u.name)}</strong><br/>
            <span>Level: ${escapeHtml(u.level)} (${escapeHtml(u.administrativeType || 'ADMIN')})</span><br/>
            <span>Code: ${escapeHtml(u.officialCode || u.code)}</span><br/>
            <span>Status: ${escapeHtml(u.verificationStatus || 'VERIFIED')}</span>
          </div>`
        );
        marker.on('click', () => {
          setActiveLocId(u.id);
          onSelectLocation?.(u.id);
        });
        marker.addTo(markerGroup);
      }
    }

    // Operational Record Hotspots with Spatial Grid Clustering
    if (clusterMarkers && zoomLevel < 9 && hotspots.length > 0) {
      const cellSize = zoomLevel <= 6 ? 0.55 : 0.25;
      const buckets = new Map<string, MapHotspotPoint[]>();
      for (const h of hotspots) {
        const key = `${Math.round(h.lat / cellSize)}::${Math.round(h.lng / cellSize)}`;
        const arr = buckets.get(key) || [];
        arr.push(h);
        buckets.set(key, arr);
      }

      buckets.forEach((items) => {
        const avgLat = items.reduce((s, x) => s + x.lat, 0) / items.length;
        const avgLng = items.reduce((s, x) => s + x.lng, 0) / items.length;
        if (items.length === 1) {
          const pt = items[0];
          const isGps = pt.coordinateSource === 'VERIFIED_GPS';
          const m = L.circleMarker([pt.lat, pt.lng], {
            radius: 7,
            color: '#ffffff',
            weight: 2,
            fillColor: isGps ? '#15803D' : '#d97706',
            fillOpacity: 0.95,
          });
          m.bindPopup(
            `<div style="font-size:12px;line-height:1.4;">
              <strong>${escapeHtml(pt.title)}</strong><br/>
              <span>${escapeHtml(pt.module)} — ${escapeHtml(MODULE_METADATA[pt.module].shortName)}</span><br/>
              <span>Location: ${escapeHtml(pt.locationName)}</span><br/>
              <span>Position: <b>${isGps ? 'Verified Field GPS' : 'Estimated Centroid (Admin Unit)'}</b></span><br/>
              <span>Status: ${escapeHtml(pt.status)} · Period: ${escapeHtml(pt.reportingPeriod)}</span>
            </div>`
          );
          m.addTo(markerGroup);
        } else {
          const hasOnlyGps = items.every((i) => i.coordinateSource === 'VERIFIED_GPS');
          const breakdown = items.reduce<Record<string, number>>((acc, i) => {
            acc[i.module] = (acc[i.module] || 0) + 1;
            return acc;
          }, {});
          const breakdownText = Object.entries(breakdown)
            .map(([mod, cnt]) => `${mod}: ${cnt}`)
            .join(', ');
          const icon = L.divIcon({
            className: 'bqqu-cluster-icon',
            html: `<div style="background:${hasOnlyGps ? '#15803D' : '#0F2942'};color:#fff;border:2px solid #fff;border-radius:9999px;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;box-shadow:0 2px 6px rgba(0,0,0,0.25);">${escapeHtml(items.length)}</div>`,
            iconSize: [28, 28],
          });
          const m = L.marker([avgLat, avgLng], { icon });
          m.bindPopup(
            `<div style="font-size:12px;line-height:1.45;">
              <strong>Cluster (${escapeHtml(items.length)} operational records)</strong><br/>
              <span>Breakdown: ${escapeHtml(breakdownText)}</span><br/>
              <span style="color:#64748b;">Zoom in to inspect individual GPS vs Estimated Centroid markers.</span>
            </div>`
          );
          m.addTo(markerGroup);
        }
      });
    } else {
      for (const pt of hotspots) {
        const isGps = pt.coordinateSource === 'VERIFIED_GPS';
        const m = L.circleMarker([pt.lat, pt.lng], {
          radius: 7,
          color: '#ffffff',
          weight: 2,
          fillColor: isGps ? '#15803D' : '#d97706',
          fillOpacity: 0.95,
        });
        m.bindPopup(
          `<div style="font-size:12px;line-height:1.4;">
            <strong>${escapeHtml(pt.title)}</strong><br/>
            <span>${escapeHtml(pt.module)} — ${escapeHtml(MODULE_METADATA[pt.module].shortName)}</span><br/>
            <span>Location: ${escapeHtml(pt.locationName)}</span><br/>
            <span>Position: <b>${isGps ? 'Verified Field GPS' : 'Estimated Centroid (Admin Unit)'}</b></span><br/>
            <span>Status: ${escapeHtml(pt.status)} · Period: ${escapeHtml(pt.reportingPeriod)}</span>
          </div>`
        );
        m.addTo(markerGroup);
      }
    }
  }, [
    geoJsonBoundaries,
    locations,
    selectedUnit,
    descendantIds,
    hotspots,
    authorizedRecords,
    showBoundaries,
    showAdminPoints,
    clusterMarkers,
    zoomLevel,
    onSelectLocation,
  ]);

  // Auto-pan & zoom Leaflet map when parent dashboard/selector changes selectedLocationId
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !selectedLocationId) return;
    const target = locMap.get(selectedLocationId);
    if (!target || typeof target.latitude !== 'number' || typeof target.longitude !== 'number') return;
    const targetZoom =
      target.level === 'REGION' ? 6 : target.level === 'ZONE' ? 8 : target.level === 'WOREDA' ? 11 : 12;
    map.setView([target.latitude, target.longitude], targetZoom, { animate: true });
  }, [selectedLocationId, locMap]);

  const handleSelectUnit = (loc: LocationUnit) => {
    setActiveLocId(loc.id);
    onSelectLocation?.(loc.id);
    if (mapInstanceRef.current && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
      const targetZoom = loc.level === 'REGION' ? 6 : loc.level === 'ZONE' ? 8 : loc.level === 'WOREDA' ? 10 : 12;
      mapInstanceRef.current.setView([loc.latitude, loc.longitude], targetZoom, { animate: true });
    }
  };

  const handleFitOromia = () => {
    setActiveLocId('loc-oromia');
    onSelectLocation?.('loc-oromia');
    mapInstanceRef.current?.setView([7.6, 38.8], 6, { animate: true });
  };

  const handleResetFilters = () => {
    setModuleFilter('ALL');
    setPeriodFilter('ALL');
    setSearchQuery('');
    setShowBoundaries(true);
    setShowVerifiedGps(true);
    setShowEstimatedCentroids(true);
    setShowAdminPoints(true);
    setClusterMarkers(true);
    handleFitOromia();
  };

  const handleExportGeoSummary = () => {
    const headers = [
      'Unit ID',
      'Official Code',
      'Name',
      'Level',
      'Classification',
      'Verification',
      'Latitude',
      'Longitude',
      'Coordinate Quality',
      'Authorized Records',
    ];
    const rows = locations.map((l) => {
      const count = authorizedRecords.filter(
        (r) => r.locationId === l.id || r.zoneId === l.id || r.woredaId === l.id || r.regionId === l.id
      ).length;
      return [
        l.id,
        l.officialCode || l.code,
        l.name,
        l.level,
        l.administrativeType || l.level,
        l.verificationStatus || 'VERIFIED',
        l.latitude ?? '',
        l.longitude ?? '',
        l.coordinateQuality || 'MISSING',
        count,
      ];
    });
    triggerFileDownload(
      `bqqu-oromia-geo-summary-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsvString(headers, rows),
      'text/csv;charset=utf-8'
    );
  };

  const moduleBreakdown = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of filteredRecords) {
      counts[r.module] = (counts[r.module] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [filteredRecords]);

  const canExport = getRoleProfile(currentUser.roleCode).canExportData;

  return (
    <div
      className={`bqqu-offline-map rounded-xl border border-slate-200 bg-white ${
        isFullscreen ? 'fixed inset-3 z-50 flex flex-col shadow-2xl' : ''
      }`}
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Compass className="h-4 w-4 text-[#0F2942]" />
          <span className="text-sm font-semibold text-[#0F2942]">Oromia Offline Interactive GIS</span>
          <span className="text-xs text-slate-500">
            · {mapReady ? 'Offline Vector + Local GeoJSON Ready' : 'Initializing...'} · Boundaries{' '}
            {geoJsonBoundaries.version || '2025.12'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => mapInstanceRef.current?.zoomIn()}
            title="Zoom in"
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => mapInstanceRef.current?.zoomOut()}
            title="Zoom out"
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitOromia}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            Fit Oromia
          </button>
          <button
            type="button"
            onClick={handleResetFilters}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          {canExport && (
            <button
              type="button"
              onClick={handleExportGeoSummary}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <Download className="h-3 w-3" /> Export CSV
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setIsFullscreen((v) => !v);
              setTimeout(() => mapInstanceRef.current?.invalidateSize(), 150);
            }}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      {!compact && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2 text-xs">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Zone, Woreda, Kebele or P-Code..."
              className="w-full rounded border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
            />
            {searchMatches.length > 0 && (
              <div className="absolute left-0 top-full z-[1000] mt-1 w-full rounded-md border border-slate-200 bg-white shadow-lg">
                {searchMatches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      handleSelectUnit(m);
                      setSearchQuery('');
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-slate-50"
                  >
                    <span className="font-medium text-slate-800">{m.name}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {m.level} · {m.officialCode || m.code}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="ALL">All Authorized Modules</option>
            {Object.values(MODULE_METADATA)
              .filter((m) => m.code !== 'M15' || getRoleProfile(currentUser.roleCode).canAccessM15Confidential)
              .map((m) => (
                <option key={m.code} value={m.code}>
                  {m.code}: {m.shortName}
                </option>
              ))}
          </select>

          <select
            value={periodFilter}
            onChange={(e) => setPeriodFilter(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="ALL">All Periods</option>
            {availablePeriods.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <div className="flex flex-wrap items-center gap-3 pl-1 text-[11px] text-slate-700">
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={showBoundaries} onChange={(e) => setShowBoundaries(e.target.checked)} />
              Polygons
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={showVerifiedGps} onChange={(e) => setShowVerifiedGps(e.target.checked)} />
              Verified GPS
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={showEstimatedCentroids}
                onChange={(e) => setShowEstimatedCentroids(e.target.checked)}
              />
              Est. Centroids
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={clusterMarkers} onChange={(e) => setClusterMarkers(e.target.checked)} />
              Cluster
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
              Grid
            </label>
          </div>
        </div>
      )}

      {/* Main Split: Leaflet Map + Drill-Down Inspector */}
      <div className={`grid grid-cols-1 ${compact ? 'lg:grid-cols-3' : 'lg:grid-cols-12'} ${isFullscreen ? 'flex-1 overflow-hidden' : ''}`}>
        <div className={`relative ${compact ? 'lg:col-span-2' : 'lg:col-span-8'}`}>
          <div ref={mapContainerRef} className={`w-full ${isFullscreen ? 'h-full min-h-[420px]' : heightClass}`} />

          {/* Map Legend */}
          <div className="pointer-events-auto absolute bottom-3 left-3 z-[500] rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-[11px] text-slate-700 shadow-sm">
            <div className="mb-1 flex items-center gap-1 font-semibold text-[#0F2942]">
              <Layers className="h-3 w-3" /> Legend (100% Offline)
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#15803D]" /> Verified Field GPS
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#d97706]" /> Est. Admin Centroid
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#0F2942]" /> Zone / Cluster
              </span>
            </div>
          </div>
        </div>

        {/* Right Drill-Down Panel */}
        <div className={`border-t border-slate-200 bg-slate-50/70 p-4 lg:border-l lg:border-t-0 ${compact ? 'lg:col-span-1' : 'lg:col-span-4'} overflow-y-auto max-h-[520px]`}>
          {/* Hierarchy Breadcrumb */}
          <div className="mb-3 flex flex-wrap items-center gap-1 text-xs">
            {breadcrumb.map((b, idx) => (
              <React.Fragment key={b.id}>
                {idx > 0 && <span className="text-slate-400">/</span>}
                <button
                  type="button"
                  onClick={() => handleSelectUnit(b)}
                  className={`font-medium hover:underline ${
                    b.id === selectedUnit?.id ? 'text-[#0F2942] font-semibold' : 'text-slate-600'
                  }`}
                >
                  {b.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          {selectedUnit && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-xs text-slate-500">
                  {selectedUnit.level} · {selectedUnit.administrativeType || 'ADMIN'} ·{' '}
                  <span className="font-mono">{selectedUnit.officialCode || selectedUnit.code}</span>
                </div>
                <div className="mt-0.5 text-base font-bold text-[#0F2942]">{selectedUnit.name}</div>
                {selectedUnit.afaanOromoName && (
                  <div className="text-xs text-slate-600">Afaan Oromo: {selectedUnit.afaanOromoName}</div>
                )}

                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2.5 text-center">
                  <div>
                    <div className="text-[11px] text-slate-500">Children</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                      {childUnits.length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Records</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-emerald-700">
                      {filteredRecords.length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Hotspots</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-[#0F2942]">
                      {hotspots.length}
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 border-t border-slate-100 pt-2 text-[11px] text-slate-600 space-y-0.5">
                  <div>
                    Verification:{' '}
                    <span className="font-semibold text-slate-800">
                      {selectedUnit.verificationStatus || 'VERIFIED'}
                    </span>
                  </div>
                  <div>
                    Coordinates:{' '}
                    <span className="font-mono">
                      {selectedUnit.latitude?.toFixed(3) ?? '—'}, {selectedUnit.longitude?.toFixed(3) ?? '—'}
                    </span>{' '}
                    ({selectedUnit.coordinateQuality || 'MISSING'})
                  </div>
                  <div>
                    Polygon Source:{' '}
                    <span className="font-medium text-slate-700">
                      {geoJsonBoundaries.features.find((f) => f.properties?.id === selectedUnit.id)?.properties
                        ?.boundaryQuality === 'OFFICIAL_POLYGON'
                        ? 'Official Survey Boundary'
                        : 'Simplified Illustrative Envelope'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Module Breakdown */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="mb-2 text-xs font-semibold text-[#0F2942]">
                  Authorized Operational Coverage
                </div>
                {moduleBreakdown.length === 0 ? (
                  <div className="text-xs text-slate-500">No authorized records in this boundary & filter.</div>
                ) : (
                  <div className="space-y-1.5">
                    {moduleBreakdown.slice(0, 6).map(([mod, cnt]) => (
                      <div key={mod} className="flex items-center justify-between text-xs">
                        <span className="text-slate-700">
                          {mod} · {MODULE_METADATA[mod as ModuleCode]?.shortName}
                        </span>
                        <span className="font-mono font-semibold tabular-nums text-slate-900">{cnt}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Child Drill-down List */}
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="mb-2 text-xs font-semibold text-[#0F2942]">
                  Sub-Units ({childUnits.length})
                </div>
                {childUnits.length === 0 ? (
                  <div className="text-xs text-slate-500">
                    Leaf unit reached (or sub-units awaiting official import).
                  </div>
                ) : (
                  <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                    {childUnits.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleSelectUnit(c)}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-slate-100"
                      >
                        <span className="font-medium text-slate-800 truncate">{c.name}</span>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0 ml-2">
                          {c.officialCode || c.code}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
