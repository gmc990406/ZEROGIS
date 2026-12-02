-- 独立自测样例；不要改成业务表名。同名对象已存在时先核查，不要覆盖。
-- 在拟测试的 PG 数据库内，以有建表权限的账号执行。适配 PostgreSQL 9.2。
CREATE SEQUENCE sde.zgw_edit_test_v4_s START WITH 501;
CREATE TABLE sde.zgw_edit_test_v4 (
 fid BIGINT PRIMARY KEY DEFAULT nextval('sde.zgw_edit_test_v4_s'),
 name VARCHAR(24) NOT NULL,
 value BIGINT,
 survey_date DATE,
 shape sde.st_geometry
);
DO $fixture$
DECLARE source_srid INTEGER;
BEGIN
 SELECT srid INTO source_srid FROM sde.st_spatial_references
 WHERE upper(definition) LIKE 'GEOGCS%' AND upper(definition) LIKE '%WGS%1984%' LIMIT 1;
 IF source_srid IS NULL THEN RAISE EXCEPTION '没有可用的WGS84地理坐标系定义'; END IF;
 INSERT INTO sde.zgw_edit_test_v4(fid,name,value,survey_date,shape)
 VALUES (101,'测试面甲',10,DATE '2026-11-18',sde.st_geometry('POLYGON ((120 32,120.01 32,120.01 32.01,120 32.01,120 32))',source_srid)),
        (205,'测试面乙',20,DATE '2026-11-18',sde.st_geometry('POLYGON ((120.02 32,120.03 32,120.03 32.01,120.02 32.01,120.02 32))',source_srid));
END $fixture$;
-- 在软件数据库连接中刷新后，查找 sde.zgw_edit_test_v4。
-- 它是未注册的独立 ST_Geometry 样例，不代表注册 SDE 的版本/归档规则已迁移。
