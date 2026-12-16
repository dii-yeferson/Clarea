"""Native Excel snapshots for account history and aggregated monitoring."""

from dataclasses import dataclass
from datetime import date, datetime, timezone
from io import BytesIO

from xlsxwriter import Workbook


XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
EXCEL_MAX_ROWS = 1_048_576


@dataclass(frozen=True)
class Column:
    key: str
    label: str
    width: int
    kind: str | None = None


EVALUATION_COLUMNS = (
    Column("code", "Código de evaluación", 26),
    Column("id", "ID de evaluación", 39),
    Column("created_at", "Fecha de registro", 27, "datetime"),
    Column("status", "Estado", 23),
    Column("sexo", "Sexo", 20),
    Column("edad", "Edad", 12),
    Column("sintomas", "Síntomas", 34),
    Column("consentimiento_uso_secundario", "Consentimiento para uso secundario", 39),
    Column("score_experimental", "Puntaje experimental", 25, "score"),
    Column("alerta_umbral", "Alerta de umbral", 21),
    Column("etiqueta_experimental", "Etiqueta experimental", 34),
    Column("modelo_version", "Versión del modelo", 48),
    Column("umbral_aplicado", "Umbral aplicado", 20, "score"),
    Column("fecha_inferencia", "Fecha de inferencia", 27, "datetime"),
    Column("hb_referencia_g_dl", "Hb de laboratorio (g/dL)", 28, "decimal"),
    Column("metodo_referencia", "Método de referencia", 29),
    Column("clasificacion_clinica_ref", "Clasificación clínica de referencia", 39),
    Column("fecha_confirmacion_lab", "Fecha de confirmación de laboratorio", 45, "datetime"),
    Column("notas_operativas", "Notas operativas", 57, "notes"),
)

EVALUATIONS = Column("evaluations", "Evaluaciones", 17)
COMPLETED = Column("completed", "Inferencias guardadas", 25)
ALERTS = Column("alerts", "Alertas experimentales", 25)
COUNT = Column("count", "Recuento", 16)
ATTEMPT_COLUMNS = (
    Column("attempts", "Intentos", 14),
    Column("succeeded", "Exitosos", 15),
    Column("rejected", "Rechazados", 17),
    Column("failed", "Fallidos", 15),
    Column("p50_ms", "Latencia p50 (ms)", 21, "latency"),
    Column("p95_ms", "Latencia p95 (ms)", 21, "latency"),
)


def _utc(value: str | datetime) -> datetime:
    timestamp = datetime.fromisoformat(value) if isinstance(value, str) else value
    if timestamp.tzinfo is not None:
        timestamp = timestamp.astimezone(timezone.utc)
    return timestamp.replace(tzinfo=None)


class WorkbookExport:
    def __init__(self, *, simulated: bool = False):
        self.output = BytesIO()
        self.workbook = Workbook(self.output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False})
        self.simulated = simulated
        self.header = self.workbook.add_format({"bold": True, "bg_color": "#163943", "font_color": "#FFFFFF"})
        self.marker = self.workbook.add_format({"bold": True, "bg_color": "#FFF0D8", "font_color": "#6D3A00"})
        self.formats = {
            "datetime": self.workbook.add_format({"num_format": "yyyy-mm-dd hh:mm:ss"}),
            "date": self.workbook.add_format({"num_format": "yyyy-mm-dd"}),
            "score": self.workbook.add_format({"num_format": "0.0000"}),
            "decimal": self.workbook.add_format({"num_format": "0.00"}),
            "latency": self.workbook.add_format({"num_format": "0.0"}),
            "notes": self.workbook.add_format({"text_wrap": True, "valign": "top"}),
        }

    def table(self, name, columns, rows=None):
        table = WorkbookTable(self, name, columns)
        if rows is not None:
            for values in rows:
                table.append(values)
            table.set_filter()
        return table

    def finish(self) -> bytes:
        self.workbook.close()
        return self.output.getvalue()


class WorkbookTable:
    def __init__(self, export, name, columns):
        self.export = export
        self.name = name
        self.columns = columns
        self.page = 0
        self.header_row = int(export.simulated)
        self._new_sheet()

    def _new_sheet(self):
        self.page += 1
        title = self.name if self.page == 1 else f"{self.name} {self.page}"
        self.sheet = self.export.workbook.add_worksheet(title)
        if self.export.simulated:
            self.sheet.write_string(0, 0, "Datos simulados", self.export.marker)
        for index, column in enumerate(self.columns):
            label = f"{column.label} (UTC)" if column.kind == "datetime" else column.label
            self.sheet.write_string(self.header_row, index, label, self.export.header)
            self.sheet.set_column(index, index, column.width)
        self.row = self.header_row + 1
        self.sheet.freeze_panes(self.row, 0)

    def append(self, record):
        if self.row == EXCEL_MAX_ROWS:
            self.set_filter()
            self._new_sheet()
        for index, column in enumerate(self.columns):
            self._write_cell(index, record[column.key], column.kind)
        self.row += 1

    def _write_cell(self, index, value, kind):
        if value is None:
            return
        if kind == "datetime":
            value = _utc(value)
        elif kind == "date" and isinstance(value, str):
            value = date.fromisoformat(value)
        elif isinstance(value, list):
            value = ", ".join(value)
        if isinstance(value, datetime):
            kind = "datetime"
        elif isinstance(value, date):
            kind = "date"
        cell_format = self.export.formats.get(kind)
        if isinstance(value, str):
            self.sheet.write_string(self.row, index, value, cell_format)
        else:
            self.sheet.write(self.row, index, value, cell_format)

    def set_filter(self):
        self.sheet.autofilter(self.header_row, 0, self.row - 1, len(self.columns) - 1)


def monitoring_workbook(report: dict) -> bytes:
    simulated = report.get("source") == "simulated"
    export = WorkbookExport(simulated=simulated)
    summary_rows = [
        ("Origen", "Datos simulados" if simulated else "Actividad de la cuenta"),
        ("Periodo (días)", report["period_days"]),
        ("Desde (UTC)", _utc(report["from"])),
        ("Hasta (UTC)", _utc(report["to"])),
        ("Mínimo de visitas por grupo visible", report["minimum_group_size"]),
    ]
    totals = (EVALUATIONS, COMPLETED, ALERTS, Column("lab_confirmed", "Confirmaciones de laboratorio", 32), *ATTEMPT_COLUMNS)
    summary_rows.extend((column.label, report["totals"][column.key]) for column in totals)
    export.table("Resumen", (Column("metric", "Indicador", 40), Column("value", "Valor", 29)), (
        {"metric": label, "value": value} for label, value in summary_rows
    ))
    export.table("Actividad diaria", (Column("date", "Fecha (UTC)", 18, "date"), EVALUATIONS, COMPLETED, ALERTS), report["daily"])
    export.table("Versiones", (
        Column("version", "Versión del modelo", 48),
        Column("encoder_sha256", "Huella ONNX", 69),
        Column("fusion_sha256", "Huella de fusión", 69),
        Column("capture_policy", "Política de captura", 33),
        *ATTEMPT_COLUMNS,
    ), report["by_version"])
    segments = (
        {"dimension": dimension, **group}
        for dimension, key in (("Edad", "by_age"), ("Sexo", "by_sex"))
        for group in report[key]
    )
    export.table("Segmentos", (Column("dimension", "Dimensión", 18), Column("group", "Grupo", 21), COUNT, ALERTS), segments)
    export.table("Calidad", (Column("group", "Resultado de revisión", 28), COUNT), report["by_quality"])
    export.table("Motivos", (Column("code", "Código de rechazo o fallo", 32), COUNT), report["reasons"])
    return export.finish()
