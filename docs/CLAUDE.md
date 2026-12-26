# Claude en la oficina

La oficina puede encargar trabajo a **Claude Code oficial** con tu suscripción
(Pro, Max, Ultra o Team). Está desactivado inicialmente. No usa claves API ni abre tus credenciales.

## Activarlo

1. Instala Claude Code desde PowerShell. No requiere administrador
   ([guía oficial](https://code.claude.com/docs/en/setup)):

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

2. Abre otra ventana e inicia sesión con tu suscripción:

   ```powershell
   claude auth login
   ```

3. En claude.ai → **Ajustes → Uso**, deja desactivado el consumo adicional de pago.
4. Comprueba el estado. No envía ninguna tarea a la IA:

   ```powershell
   npm run agent:check:claude
   ```

5. Abre **••• → Ver cola → Opciones del equipo** y marca **Habilitar Claude (Anthropic)**. Para que lo use todo el equipo,
   elige también **Claude** como proveedor; si no, asígnalo a tareas concretas.

Se necesita Claude Code 2.1.355 o posterior.

## Qué se comprueba antes de cada encargo

La oficina abre un solo proceso de Claude Code. Primero le pide el estado de la cuenta y
la cuota; el encargo solo se envía, a ese mismo proceso, si se cumple todo:

- sesión de claude.ai, sin clave API ni proveedor externo;
- plan Pro, Max, Ultra o Team;
- consumo adicional comunicado expresamente como desactivado;
- al menos un 10 % libre en las ventanas de cinco horas y semanal.

Un dato ausente o con otro formato bloquea. Durante el trabajo la cuota se vuelve a leer
cada minuto; al llegar al margen, o si aparece consumo adicional, el encargo se pausa.

Esa consulta de cuota forma parte del protocolo del CLI y del Agent SDK, que la marca como
**experimental**. Si Anthropic la cambia, Claude quedará bloqueado hasta adaptar la oficina.

## Permisos

- En la oficina, Claude arranca en una carpeta privada y vacía, sin herramientas propias:
  solo tiene las de la oficina, con los permisos de cada empleado y tus aprobaciones.
- Se ejecuta con `--restricted`: no carga tus ajustes, hooks ni complementos de Claude Code.
- El ejecutor de terminal (`agent:run -- --provider claude`) solo lee el proyecto. Con
  `--write` también edita archivos. Nunca dispone de terminal.

## Elección de modelo

Sin elección manual: Sonnet para trabajo sencillo; Opus con razonamiento medio para el
normal y alto para el complejo o las revisiones. Fable solo se usa si lo eliges tú, porque
consume más cuota. El reparto es un criterio inicial; su eficiencia no está medida.

## Límites

- Sin orientar un turno ya iniciado: una instrucción nueva lo interrumpe y lo reinicia.
- Sin escritores experimentales en paralelo ni cambio automático de modelo por saturación.
- Las cuentas Enterprise no están admitidas. Con Team, tu organización controla el consumo
  adicional (si lo activa, la oficina bloquea) y los archivos leídos quedan bajo sus normas de datos.
- Probado con el CLI oficial 2.1.358 y una cuenta Team real: la lectura de cuota, un encargo de
  solo lectura desde la terminal y otro en la oficina, resuelto por el Jefe con sus herramientas.
  El reparto entre empleados, las aprobaciones y la escritura de archivos con Claude solo se han
  probado con simulaciones.

## Ver tus sesiones de Claude Code en la oficina

Cada sesión aparece como un personaje con etiqueta de borde discontinuo, distinta de la de los
empleados del Jefe. Es una función distinta y no gasta cuota. Está activada en `office.config.json` (`providers`
incluye `claude`). Al arrancar, la oficina añade sus hooks a `~/.claude/settings.json` y copia
su script a `~/.pixel-agents/hooks/`. Conserva el resto de tus ajustes y, si no puede leer ese
archivo, no lo modifica. Los hooks solo envían avisos a la oficina de este equipo.

Para desactivarla, apaga **Instant Detection (Hooks)** en Settings, que retira los hooks, y
quita `claude` de `providers`. Quitarlo solo de la configuración no los retira.
