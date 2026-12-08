# DevAgents

![DevAgents](docs/img/devagents-portada.png)

**Trabaja con un agente o coordina un equipo con resultados que puedes revisar.**

[![Licencia Apache-2.0](https://img.shields.io/badge/licencia-Apache--2.0-blue)](LICENSE)
![Windows 10/11](https://img.shields.io/badge/escritorio-Windows%2010%2F11-blue)
![Versión 0.1.0 beta](https://img.shields.io/badge/versi%C3%B3n-0.1.0%20beta-amber)

**Español** · [English](README.md)

DevAgents es un entorno de desarrollo con agentes libre y gratuito para Windows 10/11 de 64 bits, con motor, CLI y servidor MCP que también funcionan en Linux.

> **Corte documental: 30-nov-2026.** Se compila desde el código fuente. El paquete de desarrollo se probó en el equipo de desarrollo y queda pendiente la instalación en una máquina limpia. [Informe del paquete](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt)

![Cabina de DevAgents con un proyecto, una conversación en Directo y controles de contexto](docs/img/readme-cabina-es.png)

Capturas de la cabina de depuración en Windows del 30-nov-2026 con un proyecto de muestra. La conversación y el turno de Codex usan dobles locales. La lección muestra una lección guiada de Student generada sobre el proyecto de muestra.

| | |
| --- | --- |
| **Directo con Codex**<br>Consulta la actividad del agente externo mientras corre el turno.<br>[![Actividad en vivo de Codex en Directo](docs/img/readme-directo-es.png)](docs/img/readme-directo-es.png) | **Ruta de Student**<br>Sigue el mapa de lecciones, prácticas y puntos de control.<br>[![Ruta de aprendizaje de Student](docs/img/readme-student-ruta-es.png)](docs/img/readme-student-ruta-es.png) |
| **Lección de Student**<br>Estudia un tema paso a paso con fragmentos del proyecto.<br>[![Lección de Student con un fragmento de la fuente](docs/img/readme-student-leccion-es.png)](docs/img/readme-student-leccion-es.png) | **Gobernanza y presupuesto**<br>Elige cómo se asignan los modelos y fija un cupo de llamadas de pago.<br>[![Configuración de gobernanza y presupuesto](docs/img/readme-gobernanza-es.png)](docs/img/readme-gobernanza-es.png) |

**También:** [Guía de usuario](docs/USER-GUIDE.md) · [Historial de cambios](https://github.com/ItlaStudent/DevAgents/commits/main/)

La cabina, incluido Student, está disponible en español e inglés. La ayuda de la CLI está disponible en inglés con `DEVAGENTS_LANG=en`. Los límites de idioma de la CLI y MCP figuran abajo.

## Qué puedes hacer hoy

- **Directo** (por defecto): conversar con un modelo, leer y editar el proyecto y ejecutar herramientas, con permisos y aprobaciones.
- **Orquestado**: planificar una orden, repartir tareas en espacios de Git y someter la entrega a auditoría de otro fabricante y comprobaciones deterministas.
- **Colmena**: elegir varios modelos y sus papeles para construir y auditar en paralelo.
- **Mejor de N**: comparar soluciones de varios proveedores en espacios separados.
- **Modo DevAgents**: el agente principal delega partes independientes a subagentes.
- **API y modelos locales**: registrar proveedores por API y conectar Ollama.
- **Agentes externos**: usa Codex, Claude Code, OpenCode o Gemini CLI en Directo con actividad en vivo y un aviso tras 15 segundos sin eventos. Codex puede pedir aprobación durante el turno mediante `codex app-server`.
- **Cuentas y reglas del proyecto**: cuentas aisladas de Codex y Claude Code, rotación por cuota y reglas editables por proyecto.
- **MCP y CLI nativos**: `devagents-mcp.exe` por stdio y `devagents.exe` como CLI, con archivos, terminal, Git, planes y espacios.
- **Navegador del agente**: inspecciona páginas, interactúa con ellas y gestiona vistas previas de aplicaciones. Los agentes externos pueden usar el navegador integrado mediante un puente MCP gobernado por orden, con aprobación de sitios en la cabina.
- **Grafo de la orden**: ver tareas, auditorías, grupos paralelos, memoria y replanificación.
- **Paquete y diagnóstico**: paquete instalable en el equipo de desarrollo y comando `doctor` para revisar el entorno.
- **Actualizador**: avisar de versiones y aplicar al cerrar, con consentimiento y sin órdenes en curso.
- **Entrega a una forja**: preparar rama, commit y pull request tras aprobación.
- **Modo Student** (Configuración › Modo Student): estudia una carpeta o proyecto con una ruta por temas en su propia pestaña, examen de nivel opcional y lecciones a pantalla completa con fragmentos en **En tus fuentes**. Incluye práctica, laboratorio, apuntes con repaso espaciado y tutor. Los estudios se guardan en `.student/` de su carpeta. [Guía de usuario](docs/USER-GUIDE.md#student-mode)
- **Detener y comandos de barra**: Detener cortó un turno activo en menos de dos segundos en la prueba E2E de la cabina. Usa `/cost`, `/context`, `/todos` y `/doctor` para consultar gasto, contexto, tareas y diagnóstico.

El detalle pieza por pieza, con su estado y su evidencia, está en la [tabla de capacidades](#evidencia-y-estado-de-cada-pieza) y en la [guía de usuario](docs/USER-GUIDE.md).

## Instalar y dar la primera orden

**Hoy no hay binarios descargables ni instalador publicado.** Las instrucciones siguientes son para compilar desde el código fuente. El paquete existente no equivale a una versión publicada ni a una instalación validada en máquina limpia. [Estado del paquete](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt).

Requisitos: Windows 10/11 de 64 bits, WebView2, Git para trabajar con espacios y Zig 0.16.0 y Node.js para compilar. Compilar y usar la aplicación ocupa unos **1,8 GiB**, medidos el 23-nov-2026 en un clon limpio del repositorio público: clon 0,83 GiB, caché de compilación 0,71 GiB y binarios 0,22 GiB, sin contar la instalación de Zig y Node.js ni los `node_modules` de la interfaz. La suite completa de pruebas usa además su propia caché, de unos **1,3 GiB** (medida el 23-nov-2026). [Medición](docs/evidencia/FASE1-20261121/DV-R1-espacio.txt). El lanzador avisa si quedan menos de 3 GiB. Estos pasos se contrastaron con el lanzador y la configuración de construcción; **sin probar en vivo una instalación limpia en esta revisión**. [Detalle de revisión](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

1. Clona este repositorio y abre su carpeta.
2. Ejecuta `DevAgents.bat`. Comprueba las dependencias; si falta Zig ofrece descargarlo en `toolchain\` y comprueba su SHA-256. Si falta Node.js ofrece instalar LTS con `winget`. **Los diálogos de instalación esperan tu respuesta 20 segundos y, sin respuesta, no instalan nada** (la opción por defecto es No); usa `/nodeps` si quieres impedir instalaciones automáticas. El lanzador comprueba/compila y abre la cabina en cada ejecución.
3. Elige una carpeta de proyecto de prueba. En **Configuración › Proveedores**, añade tu proveedor, o configura una CLI detectada en **Agentes externos**. El proveedor o la suscripción pueden tener sus propios costes.
4. Selecciona **Directo** y un modelo disponible. Envía una primera orden pequeña: «Lee esta carpeta y describe sus archivos sin modificarlos». Revisa la respuesta y las solicitudes de permiso antes de pedir cambios.

Las opciones leídas en el lanzador son `/rebuild` (compilación completa), `/ui` (solo interfaz), `/nodeps` (no instalar dependencias), `/devtools` (depuración) y `/limpiar` (borra caché y binarios y sale). El flujo anterior es una guía de inicio, **sin probar en vivo de punta a punta en esta revisión**. [Revisión del lanzador](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

Con Zig y Node.js ya preparados, desde la raíz:

```powershell
zig build runtime-binaries -j1
.\zig-out\bin\devagents-core.exe doctor
.\zig-out\bin\devagents-host.exe
```

Los nombres y el destino se contrastaron con `build.zig`; estos comandos no se ejecutaron en esta revisión. [Detalle de revisión](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

| Archivo en `zig-out\bin` | Uso previsto |
|---|---|
| `devagents-host.exe` | Cabina gráfica de Windows |
| `devagents-engine.exe` | Proceso del motor |
| `devagents_core.dll` | Biblioteca del motor |
| `devagents-core.exe` / `devagents.exe` | CLI; el segundo es un alias del mismo binario |
| `devagents-mcp.exe` | Servidor MCP por stdio |

Para configurar MCP, consulta la [matriz de superficie y autenticación](docs/MCP-SURFACE-MAP.md). Conectar desde una IDE externa real sigue **sin probar en vivo**.

### Linux (motor, CLI y MCP; beta)

**Beta: motor, CLI y MCP; sin cabina gráfica.** En un contenedor Ubuntu 24.04 (Docker sobre WSL2, sin red) la suite del motor pasó el 17-nov-2026: 24/24 pasos, 2276/2492 pruebas y 216 omitidas, cada una con su motivo (semántica solo de Windows o CLI externa no disponible). Hay un paquete `.tar.gz` con `devagents`, `devagents-mcp`, `key-admin`, `LICENSE` y `NOTICE`, probado en un contenedor limpio: `--version`, `doctor`, claves en `~/.config/devagents` con permisos 0700/0600 y MCP por stdio con 121 herramientas. Una orden con el trabajador de prueba planifica y despacha, pero sin modelo real no hay auditoría y la entrega queda bloqueada («sin auditar»); **una orden con modelo real en Linux está sin probar en vivo**. La contención es parcial (`posix_partial`: grupo de procesos y límites por proceso; sin delegación de cgroup v2 no hay tope de procesos). Debian 12 es un objetivo **sin medir**. No hay paquete publicado. La cabina gráfica sigue siendo solo Windows. [Suite Linux](docs/evidencia/FASE0-20261110/T9-B-suite-linux-sol-4c.txt), [paquete](docs/evidencia/FASE0-20261110/T9-B-paquete-sol.txt), [orden y MCP](docs/evidencia/FASE0-20261110/T9-B-orden-mcp-sol.txt).

## Gobierno

El gobierno de Orquestado/Colmena combina auditoría de otro fabricante, comprobaciones de citas, presupuesto, política de comandos y registro encadenado. Si no hay veredicto usable se muestra «sin auditar» (`audit_unavailable`) y se bloquea la entrega. **Directo no añade esa auditoría.** Son mecanismos con revisión de código y pruebas; su eficacia sin falsas alarmas en un caso controlado de la versión actual sigue **sin probar en vivo**. [Guía de gobierno](docs/USER-GUIDE.md).

MCP mantiene las decisiones de permisos y gasto en la cabina; sus comandos pueden requerir una aprobación humana. No es paridad total con la interfaz. [Mapa MCP](docs/MCP-SURFACE-MAP.md).

## Privacidad: qué sale del equipo

La cabina guarda por defecto sus datos en **`%LOCALAPPDATA%\DevAgents-Angel`**. Las claves API de DevAgents se cifran con DPAPI de Windows; las credenciales de las CLI las administra cada CLI. Estas afirmaciones proceden de revisar código, no de una auditoría de tráfico.

**Local no significa que todo se procese sin red.** Según la configuración y las herramientas utilizadas:

- Los mensajes, contexto, memoria y contenido de archivos leído por el agente pueden enviarse al proveedor del modelo. En **Orquestado y Colmena intervienen varios modelos**: planificador, ejecutores y auditores, posiblemente de fabricantes distintos.
- **Claude Code → Anthropic, Codex → OpenAI y Gemini CLI → Google**; OpenCode utiliza los proveedores/modelos configurados en esa CLI. Cada herramienta externa tiene sus propias reglas de datos y telemetría, que DevAgents no controla.
- **`web_search`** envía consultas a Tavily o Brave Search si están configurados con clave; sin esa clave usa DuckDuckGo. **`web_fetch`** solicita las páginas públicas indicadas. El navegador integrado carga las páginas que abras tú o el agente.
- La detección y salud de modelos consultan proveedores; las entregas, incidencias, webhooks y notificaciones contactan los servicios configurados. El actualizador consulta GitHub Releases; se puede desactivar en Ajustes. El lanzador de desarrollo descarga dependencias.

No se encontró envío de sesiones a un servidor propio de DevAgents en el código revisado. Esto **no es una certificación de ausencia de tráfico**: tampoco acredita el comportamiento de WebView2 o de las CLI de terceros.

## Pruebas y CI

GitHub Actions ejecuta comprobaciones de formato, secretos, compilación, tipos, interfaz, puente y pruebas rápidas en cada push y pull request. La suite completa corre cada noche. **La nocturna de GitHub está en rojo desde el 21-nov-2026**. Al ejecutor Windows sin Codex le faltaba el grupo de sandbox que exigía una prueba de perfil. Este código registra el motivo de omisión en ese caso y conserva el detalle del fallo en los registros. La corrección se probó en local. Queda pendiente confirmarla en una ejecución nocturna alojada. [GitHub Actions](https://github.com/ItlaStudent/DevAgents/actions)

Ejecuta `zig build test` para la suite estándar o `zig build test-e2e-cabina` para el paso que además recorre 13 flujos de punta a punta de la cabina en Windows. Este último maneja la cabina WebView2 de depuración con datos desechables y dobles locales, y cubre arranque, chat, Detener, aprobaciones, Student, configuración y varias ventanas.

## Limitaciones conocidas

Todo lo que sigue está sin resolver hoy; ninguna de estas líneas es una función verificada:

- No hay binarios ni instalador publicados, ni certificado de editor: la compilación es desde el código fuente y toda actualización exige aceptar «sin firma verificable».
- La cabina gráfica es solo Windows; en Linux no hay interfaz.
- Una orden con un modelo real en Linux no está probada en vivo; Debian 12 no está medido.
- Mejor de N, la entrega a forjas reales, el login y la rotación reales de cuentas, las herramientas del navegador dentro de WebView2 con un modelo real y una actualización completa desde una versión publicada están sin probar en vivo.
- Colmena con un fallo de auditoría deliberado y corrección, el gobierno sin falsas alarmas y la conexión MCP desde una IDE externa real están pendientes de recorrido.
- La i18n del runtime de la CLI y de las descripciones MCP está incompleta (la ayuda de la CLI sí responde en inglés con `DEVAGENTS_LANG=en`).
- Un turno de CLI externa añade unos 4–6 segundos de sobrecoste medido en un proyecto de prueba de unos 5.000 archivos.
- Queda por verificar de punta a punta un recorrido con modelo local real, incluida la navegación, la interacción y la entrega de la captura al modelo.
- Los pendientes de verificación y los límites de cada pieza están en la [tabla de capacidades](#evidencia-y-estado-de-cada-pieza); los detalles de esta revisión documental, en el [informe T10](docs/evidencia/FASE0-20261110/T10-sol-informe.txt).

## Evidencia y estado de cada pieza

«Probado» se refiere a la ejecución fechada que se enlaza, en el equipo de desarrollo. Una prueba automatizada o una revisión de código no equivale a un recorrido en vivo.

| Pieza | Para qué sirve | Estado y evidencia |
|---|---|---|
| **Directo** (por defecto) | Chat con un solo modelo, leer y editar el proyecto, y ejecutar herramientas. No añade la auditoría de Orquestado. | Órdenes reales documentadas; no implica que todos los proveedores estén probados. [Contraste A1, A9 y A16](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **Orquestado** | Planificar, repartir tareas en espacios de Git y someter la entrega a auditoría de otro fabricante y comprobaciones deterministas. | Recorridos anteriores y órdenes reales con entrega en disco (CLI, 20-nov-2026); falta el recorrido final de la versión actual con fallo deliberado. [Contraste A9 y A16](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **Colmena** | Elegir varios modelos y sus papeles para construir y auditar. | Recorrido en vivo el 20-nov-2026: orden real con 4 modelos gratuitos de 2 fabricantes, entrega verificada en disco y puerta semántica superada. Falta un recorrido con fallo de auditoría y corrección. [Validación integral](docs/evidencia/FASE1-20261120/VALIDACION-INTEGRAL-20261120.txt). |
| **Mejor de N** | Comparar soluciones de varios proveedores en espacios separados. | Construido; sin probar en vivo. [Revisión de código](docs/evidencia/FASE0-20261110/T10-sol-informe.txt). |
| **Modo DevAgents** | El agente principal delega partes independientes a subagentes. | Evidencia de dos subtareas integradas; la delegación propia tiene un nivel. [Contraste A16–A17](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **API y modelos locales** | Registrar proveedores por API y conectar Ollama. | API usadas en órdenes reales; Conexión con Ollama probada en vivo el 17-nov-2026. Falta un recorrido completo con herramientas y un modelo local real. [Contraste A7 y A12](docs/evidencia/FASE0-20261110/R3-anuncio-contra-codigo-20261112.txt). |
| **CLI externas** | Usar Codex, Claude Code, OpenCode o Gemini CLI en Directo con actividad en vivo. Codex puede pedir aprobación durante el turno. | Matriz real: 9 combinaciones de permisos con Claude Code, Codex y OpenCode; Gemini CLI sin orden real comprobada. [Salida de la matriz](docs/evidencia/FASE0-20261110/T2-matriz/matriz-1.log). |
| **Cuentas y reglas del proyecto** | Cuentas aisladas, rotación por cuota y reglas por proyecto. | Construidas y probadas con dobles; login y rotación reales sin probar en vivo. [Informe T7](docs/evidencia/FASE0-20261110/T7-informe-20261113.txt). |
| **MCP y CLI nativos** | `devagents-mcp.exe` por stdio; `devagents.exe` alias de `devagents-core.exe`. MCP expone 117 herramientas; la CLI tiene ayuda en inglés con `DEVAGENTS_LANG=en`. | Protocolo y herramientas comprobados por pruebas y cliente stdio; sin probar en vivo desde una IDE externa real. [Superficie y límites](docs/MCP-SURFACE-MAP.md), [prueba stdio](docs/evidencia/FASE0-20261110/QA-B-mcp-real.txt). |
| **Navegador del agente** | 15 herramientas para inspeccionar e interactuar con páginas. | Pruebas del host y Chromium, y recorrido del puente MCP en la cabina con un doble de Codex. Falta el recorrido con un modelo real. [Informe T6](docs/evidencia/FASE0-20261110/T6-informe-20261113.txt). |
| **Grafo de la orden** | Tareas, auditorías, grupos paralelos, memoria y replanificación con eventos del motor. | Eventos y renderizado probados; la captura T8 es sintética. [Informe](docs/evidencia/FASE0-20261110/T8-eventos-y-grafo.txt), [captura sintética](docs/evidencia/FASE0-20261110/T8-grafo-sintetico.png). |
| **Paquete y diagnóstico** | Paquete instalable en el equipo de desarrollo y comando `doctor`. | Instalación y prueba de humo en el equipo de desarrollo; falta máquina limpia y publicación. [Informe T4](docs/evidencia/FASE0-20261110/T4-informe-20261113.txt). |
| **Actualizador** | Avisar de versiones y aplicar al cerrar, con consentimiento. | Piezas probadas; sin actualización completa en vivo. No hay certificado de editor: toda actualización exige aceptar «sin firma verificable». [Informe T5](docs/evidencia/FASE0-20261110/T5-informe-20261113.txt). |
| **Entrega a una forja** | Preparar rama, commit y pull request tras aprobación. | Construido; sin probar en vivo contra servicios reales. [Revisión de código](docs/evidencia/FASE0-20261110/T10-sol-informe.txt). |

## Licencia, contribuir y apoyar

[Apache 2.0](LICENSE). Componentes de terceros: [NOTICE](NOTICE). Nombres y logotipos: [TRADEMARKS.md](TRADEMARKS.md).

Para contribuir, consulta [CONTRIBUTING.md](CONTRIBUTING.md) (firma DCO de commits) y [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Comunica vulnerabilidades en privado según [SECURITY.md](SECURITY.md).

Puedes apoyar voluntariamente en **[Ko-fi](https://ko-fi.com/itlastudent)**, pagando lo que quieras (sugerido: 5 USD). La propuesta de edición fundador es para los primeros 10 000 apoyos; no desbloquea funciones. DevAgents se plantea gratuito, sin muro de pago; los servicios de modelos pueden cobrar por su uso. [Texto de apoyo](docs/evidencia/FASE-X/PUB-005/textos-kofi-y-pagina-20261110.txt).
