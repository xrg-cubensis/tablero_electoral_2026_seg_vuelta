const map = L.map('map').setView([4.67, -74.11], 12);

L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    attribution: 'Tiles &copy; Esri'
}).addTo(map);

// Pane propio para que los puestos siempre queden encima de los polígonos,
// sin depender de cuál de los dos fetch (UPZ o puestos) termine primero.
map.createPane('puestosPane');
map.getPane('puestosPane').style.zIndex = 450; // overlayPane (donde van los polígonos) usa 400

// En móvil (ver media query en style.css), el sidebar de criterios se comporta como
// drawer que se desliza sobre el mapa; panel-derecho ya queda fijo, sin drawer.
const elSidebar = document.getElementById('sidebar');
const elOverlayMobile = document.getElementById('overlay-mobile');

function cerrarDrawerSidebar() {
    elSidebar.classList.remove('abierto');
    elOverlayMobile.classList.remove('visible');
}

function toggleDrawerSidebar() {
    const yaAbierto = elSidebar.classList.contains('abierto');
    if (yaAbierto) {
        cerrarDrawerSidebar();
    } else {
        elSidebar.classList.add('abierto');
        elOverlayMobile.classList.add('visible');
    }
}

document.getElementById('btn-toggle-sidebar').addEventListener('click', toggleDrawerSidebar);
elOverlayMobile.addEventListener('click', cerrarDrawerSidebar);

// Modal "Acerca de"
const modalAcercaDe = document.getElementById('modal-acerca-de');
document.getElementById('btn-acerca-de').addEventListener('click', () => {
    modalAcercaDe.hidden = false;
});
document.getElementById('btn-cerrar-modal').addEventListener('click', () => {
    modalAcercaDe.hidden = true;
});
modalAcercaDe.addEventListener('click', e => {
    if (e.target === modalAcercaDe) modalAcercaDe.hidden = true;
});

let criterioActual = 'ganador';
let capaUPZ;
let capaPuestos;
let minParticipacionUPZ = 0;
let maxParticipacionUPZ = 1;
let minHabilitadosUPZ = 0;
let maxHabilitadosUPZ = 1;
let minBlancoUPZ = 0;
let maxBlancoUPZ = 1;
let capaSeleccionada = null; // layer Leaflet de la UPZ actualmente seleccionada
let datosGeneralesUPZ = null; // agregado de toda Bogotá, se muestra cuando no hay selección
let mostrarEtiquetaGanador = false;
let mostrarEtiquetaUPZ = false;

// Arma el texto del tooltip de una UPZ combinando los toggles activos.
function textoEtiquetaUPZ(feature) {
    const partes = [];
    if (mostrarEtiquetaUPZ) partes.push(feature.properties.UPlNombre || '');
    if (mostrarEtiquetaGanador) partes.push((feature.properties.ab_cp || '').toUpperCase());
    return partes.join('<br>');
}

// Recorre las UPZ y añade/quita su tooltip permanente según el texto que les corresponda.
function actualizarEtiquetasUPZ() {
    if (!capaUPZ) return;
    capaUPZ.eachLayer(layer => {
        const texto = textoEtiquetaUPZ(layer.feature);
        layer.unbindTooltip();
        if (texto) {
            layer.bindTooltip(texto, { permanent: true, direction: 'center', className: 'etiqueta-upz' });
        }
    });
}

// Suma los campos relevantes de todas las UPZ para mostrar el panel de detalle
// con el mismo "shape" de propiedades que una feature individual.
function calcularDatosGenerales(data) {
    const sumar = campo => data.features.reduce((acc, f) => acc + (f.properties[campo] || 0), 0);
    return {
        UPlNombre: 'BOGOTÁ',
        votos_cepeda: sumar('votos_cepeda'),
        SUM_ABELAR: sumar('SUM_ABELAR'),
        SUM_VOTOS_: sumar('SUM_VOTOS_'),
        SUM_redond: sumar('SUM_redond'),
        SUM_Total_: sumar('SUM_Total_')
    };
}

// Los GeoJSON exportados de ArcGIS traen 'IVÃ_N_CE' / 'SUM_IVÃ_N' con problema de
// codificación (la tilde de "Iván"). Se renombran una sola vez al cargar los datos
// (ver renombrarCamposCepeda) para no referenciar esas claves fuera de aquí.
function shareGanadorUPZ(p) {
    const ganador = (p.ab_cp || '').toLowerCase();
    const votosGanador = ganador === 'cepeda' ? p.votos_cepeda : p.SUM_ABELAR;
    return p.SUM_Total_ > 0 ? votosGanador / p.SUM_Total_ : 0;
}

function shareGanadorPuesto(p) {
    const ganador = (p.depeda_es || '').toLowerCase();
    const votosGanador = ganador === 'cepeda' ? p.votos_cepeda : p.ABELARDO_D;
    return p.Total_gene > 0 ? votosGanador / p.Total_gene : 0;
}

// Renombra en el propio GeoJSON la clave con problema de codificación por un nombre limpio.
function renombrarCamposCepeda(data, claveOriginal) {
    data.features.forEach(f => {
        f.properties.votos_cepeda = f.properties[claveOriginal];
        delete f.properties[claveOriginal];
    });
    return data;
}

// Color fijo por candidato, sin graduación (usado en puestos, donde el tamaño ya codifica el %)
function colorGanador(nombre) {
    switch ((nombre || '').toUpperCase()) {
        case 'CEPEDA': return '#e93e0a';
        case 'ESPRIELLA': return '#000000';
        default: return '#0a0a0a';
    }
}

// Color categórico por candidato, graduado en intensidad según su % de votos (share 0.5-1.0)
// Cepeda: rosa-rojizo (saturado). Espriella: escala de grises (sin tinte de color).
function colorGanadorGraduado(nombre, share) {
    const t = Math.max(0, Math.min(1, (share - 0.5) / 0.5));
    const lightness = 85 - t * 55; // 85% (claro) a 30% (oscuro)
    if ((nombre || '').toUpperCase() === 'CEPEDA') {
        return `hsl(355, 75%, ${lightness}%)`;
    }
    return `hsl(0, 0%, ${lightness}%)`;
}

// Escala secuencial normalizada al rango real [min, max] observado en los datos
function escalaSecuencial(valor, min, max, colorClaro, colorOscuro) {
    const t = max > min ? Math.max(0, Math.min(1, (valor - min) / (max - min))) : 0;
    const rgb = colorClaro.map((c, i) => Math.round(c + (colorOscuro[i] - c) * t));
    return `rgb(${rgb.join(',')})`;
}

function radioPorShare(share) {
    const t = Math.max(0, Math.min(1, (share - 0.5) / 0.5));
    return 3 + t * 9; // 3px a 12px
}

function estiloUPZ(feature) {
    const p = feature.properties;
    let fillColor;
    if (criterioActual === 'ganador') {
        fillColor = colorGanadorGraduado(p.ab_cp, shareGanadorUPZ(p));
    } else if (criterioActual === 'participacion') {
        const participacion = p.SUM_Total_ / p.SUM_redond;
        fillColor = escalaSecuencial(participacion, minParticipacionUPZ, maxParticipacionUPZ, [255, 255, 204], [0, 104, 55]);
    } else if (criterioActual === 'habilitados') {
        const pctHabilitados = p.SUM_redond / datosGeneralesUPZ.SUM_redond;
        fillColor = escalaSecuencial(pctHabilitados, minHabilitadosUPZ, maxHabilitadosUPZ, [255, 236, 210], [204, 85, 0]);
    } else if (criterioActual === 'blanco') {
        const pctBlanco = p.SUM_VOTOS_ / p.SUM_Total_;
        fillColor = escalaSecuencial(pctBlanco, minBlancoUPZ, maxBlancoUPZ, [219, 233, 251], [21, 67, 130]);
    }
    return { color: '#bbb', weight: 0.5, fillColor, fillOpacity: 0.75 };
}

// Los puestos son independientes del selector de criterios: siempre color por ganador + radio por su % de votos
function estiloPuesto(feature) {
    const p = feature.properties;
    const share = shareGanadorPuesto(p);
    return {
        radius: radioPorShare(share),
        stroke: false,
        fillColor: colorGanador(p.depeda_es),
        fillOpacity: 0.85
    };
}

// Construye la leyenda a partir de las mismas funciones/valores que colorean el mapa,
// para que nunca pueda desincronizarse de lo que realmente se ve.
function renderLeyenda() {
    const cont = document.getElementById('leyenda-content');
    if (!cont) return;

    let html = '';

    if (criterioActual === 'ganador') {
        html += `
            <div class="legend-row">
                <span class="legend-label">Iván Cepeda</span>
                <div class="legend-scale" style="background: linear-gradient(to right, hsl(355, 75%, 85%), hsl(355, 75%, 30%));"></div>
            </div>
            <div class="legend-row">
                <span class="legend-label">Abelardo de la Espriella</span>
                <div class="legend-scale" style="background: linear-gradient(to right, hsl(0, 0%, 85%), hsl(0, 0%, 30%));"></div>
            </div>
            <div class="legend-scale-labels">
                <span>50% de los votos</span>
                <span>100% de los votos</span>
            </div>
        `;
    } else if (criterioActual === 'participacion') {
        const minPct = Math.round(minParticipacionUPZ * 100);
        const maxPct = Math.round(maxParticipacionUPZ * 100);
        html += `
            <div class="legend-row">
                <span class="legend-label">Participación electoral</span>
                <div class="legend-scale" style="background: linear-gradient(to right, rgb(255, 255, 204), rgb(0, 104, 55));"></div>
            </div>
            <div class="legend-scale-labels">
                <span>${minPct}%</span>
                <span>${maxPct}%</span>
            </div>
        `;
    } else if (criterioActual === 'habilitados') {
        const minPct = (minHabilitadosUPZ * 100).toFixed(1);
        const maxPct = (maxHabilitadosUPZ * 100).toFixed(1);
        html += `
            <div class="legend-row">
                <span class="legend-label">Votantes habilitados (% del total Bogotá)</span>
                <div class="legend-scale" style="background: linear-gradient(to right, rgb(255, 236, 210), rgb(204, 85, 0));"></div>
            </div>
            <div class="legend-scale-labels">
                <span>${minPct}%</span>
                <span>${maxPct}%</span>
            </div>
        `;
    } else if (criterioActual === 'blanco') {
        const minPct = (minBlancoUPZ * 100).toFixed(1);
        const maxPct = (maxBlancoUPZ * 100).toFixed(1);
        html += `
            <div class="legend-row">
                <span class="legend-label">Voto en blanco (% del total de votos de la UPZ)</span>
                <div class="legend-scale" style="background: linear-gradient(to right, rgb(219, 233, 251), rgb(21, 67, 130));"></div>
            </div>
            <div class="legend-scale-labels">
                <span>${minPct}%</span>
                <span>${maxPct}%</span>
            </div>
        `;
    }

    const puestosVisibles = document.getElementById('toggle-puestos').checked;
    if (puestosVisibles) {
        html += `
            <div class="legend-divider"></div>
            <div class="legend-row legend-row--dots">
                <span class="legend-dot" style="background:${colorGanador('CEPEDA')}"></span>
                <span class="legend-label" style="margin:0;">Puesto ganado por Cepeda</span>
            </div>
            <div class="legend-row legend-row--dots">
                <span class="legend-dot" style="background:${colorGanador('ESPRIELLA')}"></span>
                <span class="legend-label" style="margin:0;">Puesto ganado por Espriella</span>
            </div>
            <p class="legend-note">El tamaño del punto indica qué tan amplio fue el triunfo en ese puesto.</p>
        `;
    }

    cont.innerHTML = html;
}

// Panel de detalle de la UPZ seleccionada: siempre muestra lo mismo (votos por candidato,
// voto en blanco, participación), sin importar el criterio activo en los polígonos.
function renderDetalleUPZ(p) {
    const cont = document.getElementById('panel-detalle-upz');

    const votosCepeda = p.votos_cepeda || 0;
    const votosEspriella = p.SUM_ABELAR || 0;
    const votosBlanco = p.SUM_VOTOS_ || 0;
    const maxVotos = Math.max(votosCepeda, votosEspriella, votosBlanco, 1);

    const habilitados = p.SUM_redond || 0;
    const totalVotos = p.SUM_Total_ || 0;
    const participacionPct = habilitados > 0 ? Math.round((totalVotos / habilitados) * 100) : 0;
    const desinteresados = habilitados - totalVotos;

    const barra = (valor, color) => {
        const alturaPct = Math.round((valor / maxVotos) * 100);
        const pctDelTotal = totalVotos > 0 ? Math.round((valor / totalVotos) * 100) : 0;
        return `<div class="barra-col">
            <span class="barra-valor">${valor.toLocaleString('es-CO')}</span>
            <span class="barra-pct">${pctDelTotal}%</span>
            <div class="barra" style="height:${alturaPct}%; background:${color};"></div>
        </div>`;
    };

    cont.innerHTML = `
        <h3>${p.UPlNombre || 'UPZ'}</h3>
        <div class="barras-chart">
            <div class="barra-item">
                ${barra(votosCepeda, '#7b2cbf')}
                <span class="barra-label">Cepeda</span>
            </div>
            <div class="barra-item">
                ${barra(votosEspriella, '#888888')}
                <span class="barra-label">Espriella</span>
            </div>
            <div class="barra-item">
                ${barra(votosBlanco, '#dbe9fb')}
                <span class="barra-label">Voto en blanco</span>
            </div>
        </div>
        <p><strong>Votantes habilitados:</strong> ${habilitados.toLocaleString('es-CO')}</p>
        <p><strong>Participación:</strong> ${totalVotos.toLocaleString('es-CO')} (${participacionPct}%)</p>
        <p><strong>Desinteresados:</strong> ${desinteresados.toLocaleString('es-CO')}</p>
    `;
}

// Contenido del popup de un puesto de votación: misma tarjeta que el panel de detalle
// de UPZ (barras + datos), armada con los campos propios del puesto.
function contenidoPuestoPopup(p) {
    const votosCepeda = p.votos_cepeda || 0;
    const votosEspriella = p.ABELARDO_D || 0;
    const votosBlanco = p.VOTOS_EN_B || 0;
    const maxVotos = Math.max(votosCepeda, votosEspriella, votosBlanco, 1);

    const habilitados = p.redondear || 0;
    const totalVotos = p.Total_gene || 0;
    const participacionPct = habilitados > 0 ? Math.round((totalVotos / habilitados) * 100) : 0;
    const desinteresados = habilitados - totalVotos;

    const barra = (valor, color) => {
        const alturaPct = Math.round((valor / maxVotos) * 100);
        const pctDelTotal = totalVotos > 0 ? Math.round((valor / totalVotos) * 100) : 0;
        return `<div class="barra-col">
            <span class="barra-valor">${valor.toLocaleString('es-CO')}</span>
            <span class="barra-pct">${pctDelTotal}%</span>
            <div class="barra" style="height:${alturaPct}%; background:${color};"></div>
        </div>`;
    };

    return `
        <div id="popup-puesto">
            <h3>${p.Nombre_d_1 || 'Puesto de votación'}</h3>
            <div class="barras-chart">
                <div class="barra-item">
                    ${barra(votosCepeda, '#7b2cbf')}
                    <span class="barra-label">Cepeda</span>
                </div>
                <div class="barra-item">
                    ${barra(votosEspriella, '#888888')}
                    <span class="barra-label">Espriella</span>
                </div>
                <div class="barra-item">
                    ${barra(votosBlanco, '#dbe9fb')}
                    <span class="barra-label">Voto en blanco</span>
                </div>
            </div>
            <p><strong>Votantes habilitados:</strong> ${habilitados.toLocaleString('es-CO')}</p>
            <p><strong>Participación:</strong> ${totalVotos.toLocaleString('es-CO')} (${participacionPct}%)</p>
            <p><strong>Desinteresados:</strong> ${desinteresados.toLocaleString('es-CO')}</p>
        </div>
    `;
}

let puestoSeleccionado = null; // layer Leaflet del puesto con popup abierto

// El botón "Limpiar selección" sirve tanto para la UPZ seleccionada como para el
// puesto con popup abierto: se muestra si cualquiera de los dos está activo.
function actualizarBotonLimpiar() {
    const hayAlgoSeleccionado = capaSeleccionada || puestoSeleccionado;
    document.getElementById('btn-limpiar-seleccion').style.display = hayAlgoSeleccionado ? 'block' : 'none';
}

function seleccionarPuesto(layer) {
    puestoSeleccionado = layer;
    layer.setStyle({ fillColor: '#39ff14' });
    actualizarBotonLimpiar();
}

function deseleccionarPuesto(layer) {
    layer.setStyle(estiloPuesto(layer.feature));
    if (puestoSeleccionado === layer) {
        puestoSeleccionado = null;
    }
    actualizarBotonLimpiar();
}

function seleccionarUPZ(layer) {
    if (capaSeleccionada === layer) {
        limpiarSeleccionUPZ();
        return;
    }
    if (capaSeleccionada) {
        capaSeleccionada.setStyle(estiloUPZ(capaSeleccionada.feature));
    }

    capaSeleccionada = layer;
    layer.setStyle({ color: '#222', weight: 2 });
    layer.bringToFront();

    renderDetalleUPZ(layer.feature.properties);
    actualizarBotonLimpiar();
}

// Sin selección, el panel muestra el agregado de toda Bogotá en vez de ocultarse.
function limpiarSeleccionUPZ() {
    if (capaSeleccionada) {
        capaSeleccionada.setStyle(estiloUPZ(capaSeleccionada.feature));
    }
    capaSeleccionada = null;
    renderDetalleUPZ(datosGeneralesUPZ);
    actualizarBotonLimpiar();
}

// Limpia lo que esté seleccionado: la UPZ, el puesto (cerrando su popup), o ambos.
function limpiarSeleccionActual() {
    if (capaSeleccionada) {
        limpiarSeleccionUPZ();
    }
    if (puestoSeleccionado) {
        map.closePopup(); // dispara 'popupclose' -> deseleccionarPuesto
    }
}

// Control custom de Leaflet: botón "Limpiar selección", oculto hasta que haya UPZ o puesto seleccionado.
const controlLimpiarSeleccion = L.control({ position: 'topright' });
controlLimpiarSeleccion.onAdd = function () {
    const div = L.DomUtil.create('div', 'leaflet-control leaflet-bar leaflet-control-limpiar');
    div.id = 'btn-limpiar-seleccion';
    div.style.display = 'none';
    div.innerHTML = '<button type="button">Limpiar selección</button>';
    L.DomEvent.disableClickPropagation(div);
    div.querySelector('button').addEventListener('click', limpiarSeleccionActual);
    return div;
};
controlLimpiarSeleccion.addTo(map);

fetch('geodata/resultados_upz.json')
    .then(response => response.json())
    .then(data => {
        renombrarCamposCepeda(data, 'SUM_IVÃ_N');

        const participaciones = data.features.map(f => f.properties.SUM_Total_ / f.properties.SUM_redond);
        minParticipacionUPZ = Math.min(...participaciones);
        maxParticipacionUPZ = Math.max(...participaciones);

        datosGeneralesUPZ = calcularDatosGenerales(data);
        renderDetalleUPZ(datosGeneralesUPZ);

        const habilitadosPct = data.features.map(f => f.properties.SUM_redond / datosGeneralesUPZ.SUM_redond);
        minHabilitadosUPZ = Math.min(...habilitadosPct);
        maxHabilitadosUPZ = Math.max(...habilitadosPct);

        const blancoPct = data.features.map(f => f.properties.SUM_VOTOS_ / f.properties.SUM_Total_);
        minBlancoUPZ = Math.min(...blancoPct);
        maxBlancoUPZ = Math.max(...blancoPct);

        capaUPZ = L.geoJSON(data, {
            style: estiloUPZ,
            onEachFeature: (feature, layer) => {
                layer.on('click', () => seleccionarUPZ(layer));
            }
        }).addTo(map);
        renderLeyenda();
        actualizarEtiquetasUPZ();
    });

fetch('geodata/puestos_votacion.json')
    .then(response => response.json())
    .then(data => {
        renombrarCamposCepeda(data, 'IVÃ_N_CE');

        capaPuestos = L.geoJSON(data, {
            pointToLayer: (feature, latlng) => L.circleMarker(latlng, { ...estiloPuesto(feature), pane: 'puestosPane' }),
            onEachFeature: (feature, layer) => {
                layer.bindPopup(contenidoPuestoPopup(feature.properties), { maxWidth: 240, minWidth: 210 });
                layer.on('popupopen', () => seleccionarPuesto(layer));
                layer.on('popupclose', () => deseleccionarPuesto(layer));
            }
        }).addTo(map);
    });

document.getElementById('toggle-etiqueta-ganador').addEventListener('change', e => {
    mostrarEtiquetaGanador = e.target.checked;
    actualizarEtiquetasUPZ();
});

document.getElementById('toggle-etiqueta-upz').addEventListener('change', e => {
    mostrarEtiquetaUPZ = e.target.checked;
    actualizarEtiquetasUPZ();
});

document.querySelectorAll('input[name="criterio"]').forEach(radio => {
    radio.addEventListener('change', e => {
        criterioActual = e.target.value;
        capaUPZ.setStyle(estiloUPZ);
        if (capaSeleccionada) {
            capaSeleccionada.setStyle({ color: '#222', weight: 2 });
            capaSeleccionada.bringToFront();
        }
        renderLeyenda();
    });
});

document.getElementById('toggle-puestos').addEventListener('change', e => {
    if (e.target.checked) {
        map.addLayer(capaPuestos);
    } else {
        map.removeLayer(capaPuestos);
    }
    renderLeyenda();
});