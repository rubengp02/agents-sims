# Tu oficina de agentes

1. Haz doble clic en **ABRIR-OFICINA.cmd**. Se abrirá el navegador en <http://127.0.0.1:4173>.
2. Trabaja con Claude Code o Codex como haces normalmente. Tus sesiones aparecen como personajes,
   con el nombre de su carpeta y una etiqueta de borde discontinuo.
3. Para apagarla, haz doble clic en **CERRAR-OFICINA.cmd**. Cerrar solo el navegador la deja funcionando.

Después de reiniciar Windows, vuelve a abrirla. Si la reinicias con el navegador abierto, actualiza la página.

## La barra inferior

| Botón              | Para qué sirve                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| **Te necesitan**   | Sesiones que esperan tu permiso, te preguntan algo, han terminado o llevan más de diez minutos sin novedades. |
| **Otras sesiones** | Qué hace cada sesión, cuánto contexto ocupa, qué ha hecho, el historial de siete días y la cuota.             |
| **Diseño**         | Editor de la oficina: distribución, suelos, paredes, muebles, zonas y mascotas.                               |
| **Ajustes**        | Sonidos, etiquetas, importar y exportar el diseño.                                                            |
| **Conversaciones** | Encargar trabajo desde la oficina.                                                                            |

### Zonas de proyecto

Hay tres zonas de seis puestos. Las sesiones de un mismo proyecto se sientan juntas y cada proyecto nuevo
ocupa una zona libre; con más de tres, comparten. Para fijar tú qué zona usa cada proyecto, abre
**Diseño** y sus zonas. La oficina se ajusta a la ventana; si cambias el zoom, se respeta hasta recargar.

### Avisos de Windows

En **Te necesitan**, marca **Avisarme en Windows cuando esté en otra ventana**. El aviso dice qué
proyecto te necesita, sin mostrar el comando. La pestaña de la oficina tiene que seguir abierta.

### Responder a los permisos desde la oficina

Está desactivado. Para usarlo, marca **Responder aquí a los permisos de Claude Code** en **Te necesitan**.

- Verás la herramienta y todo lo que va a recibir. Puedes permitirlo una vez, denegarlo o dejarlo para Claude.
- Nada se aprueba solo. Si no respondes en dos minutos, cierras la oficina o algo falla, Claude te
  lo pregunta como siempre. Las preguntas y los planes de Claude se responden siempre en Claude.
- En una terminal, la pregunta de Claude puede no salir hasta que la oficina la devuelva: pulsa
  **Responder en Claude** o desactiva la opción.
- Las sesiones que ya estaban abiertas pueden necesitar reiniciarse para usarlo.
- Un programa que ya se ejecute con tu usuario podría hablar con la oficina local. Con sesiones a las
  que permites ejecutar cualquier comando sin preguntar, déjalo desactivado.

## Encargar trabajo

Abre **Conversaciones**, elige la carpeta, escribe y pulsa **Enviar**. Lo hace **un solo agente**, que en
la comparación medida dio el mismo resultado que el equipo con menos tiempo y menos cuota.

Para un trabajo grande que necesite varios papeles y revisión, abre **Opciones del encargo** y marca
**El Jefe coordina al equipo hasta completar el objetivo**.

Se usan los programas oficiales con tu suscripción, sin claves API. Antes de cada encargo se comprueba
la cuota incluida. Codex es el proveedor inicial; Claude se activa como explica [su guía](docs/CLAUDE.md).

También puedes usar **EJECUTAR-TAREA.cmd** (Codex, solo lectura por defecto) y **COMPROBAR-AGENTES.cmd**,
que consulta el estado sin enviar trabajo a la IA.

## Si algo no aparece

- Una sesión aparece cuando tiene actividad. Si lleva más de un día parada, no vuelve al reiniciar hasta que escriba.
- Para dejar de ver las sesiones de Claude, quita `claude` de `providers` en `office.config.json`.
- El registro está en `.local-office/server.log`. Se renueva al arrancar si supera 5 MB.
- No se ven las sesiones de otro ordenador o de otro usuario.

## Más información

- [Uso del equipo y límites](docs/EQUIPO_MULTIAGENTE.md) y [ejecución oficial](docs/EJECUCION_OFICIAL.md).
- [Instalación, comprobaciones y límites](docs/INSTALACION_LOCAL.md).
- [Proyecto original](https://github.com/josephndex/pixel-office) y [licencia](LICENSE).
