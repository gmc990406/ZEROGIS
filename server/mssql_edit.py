"""SQL Server original-source transport. Native edit core owns the drafts."""

from contextlib import closing
import importlib.util
import threading

from edit_original_db import SourceError, deny, qi


DRIVERS = ("ODBC Driver 18 for SQL Server", "ODBC Driver 17 for SQL Server")
INTEGER_FIELDS = {"tinyint", "smallint", "int", "bigint"}


def available():
    if importlib.util.find_spec("pyodbc") is None:
        return False
    import pyodbc
    return any(driver in pyodbc.drivers() for driver in DRIVERS)


def connection_string(config, driver):
    def brace(value):
        return "{" + str(value).replace("}", "}}") + "}"

    values = {"DRIVER": driver, "SERVER": "tcp:" + config["host"] + "," + str(config["port"]),
              "DATABASE": config["database"], "UID": config["username"], "PWD": config.get("password", "")}
    return ";".join(name + "=" + brace(value) for name, value in values.items()) + ";Encrypt=yes;TrustServerCertificate=yes"


class SQLServer:
    def __init__(self, config, cancel=None):
        if not available():
            deny("SQL Server 写回需要 Microsoft ODBC Driver 17 或 18（64 位）")
        import pyodbc
        self.odbc = pyodbc
        self.cancel = cancel
        driver = next(name for name in DRIVERS if name in pyodbc.drivers())
        try:
            self.connection = pyodbc.connect(connection_string(config, driver), autocommit=True, timeout=8)
            self.connection.timeout = 35
            self.query("SET QUOTED_IDENTIFIER ON; SET LOCK_TIMEOUT 12000; SET NOCOUNT ON")
        except (pyodbc.Error, SourceError):
            if hasattr(self, "connection"):
                self.connection.close()
            raise SourceError("SOURCE_UNAVAILABLE", "SQL Server 原库连接失败，请检查网络、账号和数据库名称") from None

    def begin(self):
        self.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
        self.connection.autocommit = False

    def finish(self, commit):
        if commit:
            self.connection.commit()
        else:
            self.connection.rollback()
        self.connection.autocommit = True

    def close(self):
        self.connection.close()

    def query(self, statement, values=()):
        if self.cancel is not None and self.cancel.is_set():
            raise SourceError("EDIT_CANCELLED", "SQL Server 操作已取消")
        with closing(self.connection.cursor()) as cursor:
            finished = threading.Event()

            def interrupt():
                while not finished.wait(.1):
                    if self.cancel.is_set():
                        try:
                            cursor.cancel()
                        except self.odbc.Error:
                            pass
                        return

            watcher = threading.Thread(target=interrupt, daemon=True) if self.cancel is not None else None
            if watcher:
                watcher.start()
            try:
                cursor.execute(statement, *values)
                while cursor.description is None:
                    if not cursor.nextset():
                        return []
                columns = [col[0].lower() for col in cursor.description]
                return [dict(zip(columns, row)) for row in cursor]
            except self.odbc.Error as error:
                state = str(error.args[0]) if error.args else ""
                if self.cancel is not None and self.cancel.is_set():
                    raise SourceError("EDIT_CANCELLED", "SQL Server 操作已取消") from None
                if state == "40001" or state in {"HYT00", "HYT01"} or "(1222)" in str(error):
                    raise SourceError("SOURCE_CONFLICT", "SQL Server 来源正在被其他事务修改或锁定") from None
                if state.startswith(("22", "23")):
                    raise SourceError("VALIDATION_FAILED", "输入违反 SQL Server 字段或原库约束") from None
                raise SourceError("SOURCE_IO", "SQL Server 操作未完成，请检查对象权限和字段能力") from None
            finally:
                finished.set()
                if watcher:
                    watcher.join()


def resolve_table(query, metadata):
    tables = query("""SELECT t.object_id,s.name AS schema_name,t.name AS table_name
                     FROM sys.tables t JOIN sys.schemas s ON t.schema_id=s.schema_id
                     WHERE t.name=? AND (?='' OR s.name=?) AND t.is_ms_shipped=0 AND t.temporal_type<>1""",
                   (metadata["table"], metadata.get("schema", ""), metadata.get("schema", "")))
    if len(tables) != 1:
        deny("SQL Server 来源不是唯一的可编辑业务表，请重新选择 schema 下的表")
    return tables[0]


def is_registered(query, schema, table):
    registries = query("""SELECT s.name AS schema_name,t.name AS table_name
                          FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
                          WHERE LOWER(s.name) IN ('sde','dbo')
                            AND LOWER(t.name) IN ('sde_table_registry','table_registry')""")
    for entry in registries:
        registry = qi(entry["schema_name"]) + "." + qi(entry["table_name"])
        if query('SELECT 1 AS present FROM ' + registry + ' WHERE LOWER("owner")=LOWER(?) AND LOWER("table_name")=LOWER(?)',
                 (schema, table)):
            return True
    if not registries:
        rights=query("""SELECT HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','VIEW DEFINITION') AS catalog_visible,
                                  HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','SELECT') AS database_read""")[0]
        if not (rights["catalog_visible"] or rights["database_read"]):
            deny("SQL Server 账号无法确认库中是否存在 ArcSDE 注册表，请使用可读取注册表或具备数据库目录可见权限的连接")
    return False


def source_fields(query, object_id, qualified, geometry):
    columns = query("""SELECT c.name,t.name AS xtype,c.max_length,c.scale,c.is_nullable,
                          c.is_computed,c.is_identity,c.generated_always_type,d.definition AS default_value
                       FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.system_type_id
                            AND t.system_type_id=c.system_type_id
                       LEFT JOIN sys.default_constraints d ON d.object_id=c.default_object_id
                       WHERE c.object_id=? ORDER BY c.column_id""", (object_id,))
    keys = query("""SELECT c.name FROM sys.indexes i
                    JOIN sys.index_columns k ON k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal=1
                    JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
                    WHERE i.object_id=? AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0
                      AND i.is_hypothetical=0 AND c.is_nullable=0
                      AND NOT EXISTS(SELECT 1 FROM sys.index_columns other WHERE other.object_id=i.object_id
                          AND other.index_id=i.index_id AND other.key_ordinal>1)
                    ORDER BY i.is_primary_key DESC,i.index_id""", (object_id,))
    by_name = {c["name"]: c for c in columns}
    fid = next((key["name"] for key in keys if by_name.get(key["name"], {}).get("xtype") in INTEGER_FIELDS), None)
    rights = query("""SELECT HAS_PERMS_BY_NAME(?, 'OBJECT','INSERT') AS ins,
                           HAS_PERMS_BY_NAME(?, 'OBJECT','UPDATE') AS upd,
                           HAS_PERMS_BY_NAME(?, 'OBJECT','DELETE') AS del""", (qualified,)*3)[0]
    rights = [bool(rights[key]) for key in ("ins", "upd", "del")]
    if fid and not (by_name[fid]["is_identity"] or by_name[fid]["default_value"]):
        rights[0] = False

    fields = []
    integer = {"tinyint", "smallint", "int", "bit"}
    date_types = {"date": "Date", "time": "Time", "datetime": "DateTime", "datetime2": "DateTime", "smalldatetime": "DateTime"}
    text_types = {"varchar", "nvarchar", "char", "nchar", "text", "ntext"}
    real = {"float", "real"}
    writable = integer | {"bigint", "decimal", "numeric", "money", "smallmoney"} | text_types | real | date_types.keys()
    for c in columns:
        name, kind = c["name"], c["xtype"]
        if name == geometry or kind in {"geometry", "geography"}:
            continue
        typed = "Integer" if kind in integer else "Integer64" if kind == "bigint" else "Real" if kind in real else date_types.get(kind, "String")
        generated = bool(c["is_computed"] or c["is_identity"] or c["generated_always_type"])
        readonly = generated or name == fid or kind not in writable
        width = max(c["max_length"], 0) if kind in {"varchar", "nvarchar", "char", "nchar"} else 0
        if kind in {"nvarchar", "nchar"}:
            width //= 2
        fields.append({"name": name, "type": typed, "subtype": "Boolean" if kind == "bit" else "Int16" if kind == "smallint" else "None",
                       "nullable": bool(c["is_nullable"]), "width": width, "precision": c["scale"],
                       "unique": name == fid, "default": c["default_value"] or "", "readonly": readonly, "generated": generated,
                       "primary": name == fid, "readonlyReason": "原库主键、自动或复杂字段" if readonly else ""})
    return fields, fid, rights
