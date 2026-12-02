"""GDAL lease fairness, cancellation propagation and subprocess cleanup."""
import os
from pathlib import Path
import sys
import threading
import time
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"server"))
from gdal_runtime import GdalCoordinator,GdalCancelled,GdalBusy
import gdal_bridge


class TestGdalLifecycle(unittest.TestCase):
 def test_priority_interactive_not_starved_by_two_viewports(self):
  pool=GdalCoordinator(total=4,viewport_limit=2)
  gate=threading.Event()
  acquired=[threading.Event(),threading.Event()]
  failures=[]
  def hold(i):
   try:
    with pool.job("viewport","owner",epoch="viewport_123"+str(i),wait=3):
     acquired[i].set()
     gate.wait(3)
   except Exception as e:failures.append(e)
  threads=[threading.Thread(target=hold,args=(i,)) for i in (0,1)]
  for t in threads:t.start()
  try:
   self.assertTrue(all(x.wait(2) for x in acquired))
   start=time.monotonic()
   with pool.job("interactive","owner",wait=.5):
    self.assertEqual(pool.snapshot()["activeViewport"],2)
    self.assertEqual(pool.snapshot()["active"],3)
   self.assertLess(time.monotonic()-start,.5)
   self.assertFalse(failures)
  finally:
   gate.set()
   for t in threads:t.join(3)
  self.assertEqual(pool.snapshot()["active"],0)

 def test_cancel_epoch_and_late_request_tombstone(self):
  pool=GdalCoordinator(total=4,viewport_limit=2)
  event=threading.Event()
  started=threading.Event()
  exited=threading.Event()
  def running():
   try:
    with pool.job("viewport","owner",epoch="viewport_v1",wait=3) as signal:
     started.set()
     event.wait(3)
     self.assertTrue(signal.is_set())
   except GdalCancelled:
    exited.set()
  t=threading.Thread(target=running);t.start()
  self.assertTrue(started.wait(2))
  self.assertEqual(pool.cancel("other","viewport_v1"),0)
  self.assertEqual(pool.snapshot()["active"],1)
  self.assertEqual(pool.cancel("owner","viewport_v1"),1)
  event.set();t.join(3)
  self.assertFalse(t.is_alive());self.assertTrue(exited.is_set())
  with self.assertRaises(GdalCancelled):
   with pool.job("viewport","owner",epoch="viewport_v1",wait=.1):pass
  with pool.job("viewport","other",epoch="viewport_other",wait=.2):pass
  self.assertEqual(pool.snapshot()["active"],0)

 def test_queued_viewport_cancelled(self):
  pool=GdalCoordinator(total=3,viewport_limit=1)
  gate=threading.Event();started=threading.Event()
  def occupy():
   with pool.job("viewport","owner",epoch="viewport_older",wait=1):
    started.set();gate.wait(3)
  thread=threading.Thread(target=occupy);thread.start()
  self.assertTrue(started.wait(2))
  outcome=[]
  def waiting():
   try:
    with pool.job("viewport","owner",epoch="viewport_newer",wait=2):outcome.append("entered")
   except GdalCancelled:outcome.append("cancelled")
  waiter=threading.Thread(target=waiting);waiter.start()
  try:
   for i in range(20):
    if pool.snapshot()["waitingViewport"]:break
    time.sleep(.02)
   self.assertEqual(pool.snapshot()["waitingViewport"],1)
   pool.cancel("owner","viewport_newer")
   waiter.join(1.5)
   self.assertEqual(outcome,["cancelled"])
  finally:
   gate.set();thread.join(2)
  self.assertEqual(pool.snapshot()["active"],0)

 def test_real_subprocess_cancel_releases_slot(self):
  # Execute installed Python as a test stand-in for a blocked ogr2ogr.exe:
  # this validates the same Popen + terminate/kill code path without touching GDB.
  pool=GdalCoordinator(total=4,viewport_limit=2)
  result=[];entered=threading.Event()
  def job():
   try:
    with pool.job("viewport","owner",epoch="viewport_slow",wait=2):
     entered.set()
     with patch.object(gdal_bridge,"GDAL_BIN",Path(sys.executable).parent),\
          patch.object(gdal_bridge,"available",return_value=True),\
          patch.object(gdal_bridge,"environment",return_value=os.environ.copy()):
      gdal_bridge.run(Path(sys.executable).name,"-c","import time;time.sleep(8)",timeout=12)
   except (GdalCancelled,gdal_bridge.GdalAborted):result.append("cancelled")
  t=threading.Thread(target=job)
  t.start()
  try:
   self.assertTrue(entered.wait(2))
   time.sleep(.25)
   t0=time.monotonic()
   pool.cancel("owner","viewport_slow")
   t.join(3)
   self.assertFalse(t.is_alive(),"GDAL child process must exit after cancel, not at 12s timeout")
   self.assertLess(time.monotonic()-t0,2.5)
   self.assertEqual(result,["cancelled"])
   self.assertEqual(pool.snapshot()["active"],0)
  finally:
   pool.cancel("owner","viewport_slow")
   t.join(4)


class TestAttributeFastPath(unittest.TestCase):
 def test_selected_fids_return_in_requested_order_and_report_missing(self):
  from unittest.mock import patch
  import gdal_stream
  rows={"type":"FeatureCollection","features":[
   {"id":3,"properties":{"name":"A"}},{"id":11,"properties":{"name":"B"}}]}
  with patch.object(gdal_stream,"_layer",return_value=({"name":"Parcels","fidField":"OBJECTID"},{})),\
       patch.object(gdal_stream.ogr,"attribute_fid_features",return_value=rows) as query:
   result=gdal_stream.attributes_by_fids("fixture.gdb","Parcels",["11",4,"3"])
   query.assert_called_once_with(Path("fixture.gdb"),"Parcels",[11,4,3])
   self.assertEqual([row["id"] for row in result["rows"]],["11","3"])
   self.assertEqual(result["missingFids"],["4"])
   with self.assertRaisesRegex(ValueError,"重复"):
    gdal_stream.attributes_by_fids("fixture.gdb","Parcels",["11",11])
   with self.assertRaisesRegex(ValueError,"无效"):
    gdal_stream.attributes_by_fids("fixture.gdb","Parcels",["1 OR 1=1"])
   with self.assertRaisesRegex(ValueError,"非请求"):
    gdal_stream.attributes_by_fids("fixture.gdb","Parcels",[8])
   self.assertEqual(query.call_count,2)

 def test_selected_fids_accept_zero_without_a_named_fid_column(self):
  from unittest.mock import patch
  import gdal_stream
  with patch.object(gdal_stream,"_layer",return_value=({"name":"Layer","fidField":""},{})),\
       patch.object(gdal_stream.ogr,"attribute_fid_features",return_value={"type":"FeatureCollection","features":[{"id":0}]}) as query:
   result=gdal_stream.attributes_by_fids("fixture.shp","Layer",[0])
   query.assert_called_once_with(Path("fixture.shp"),"Layer",[0])
   self.assertEqual(result["rows"],[{"id":"0","properties":{}}])

 def test_first_page_does_not_use_sqlite_and_cursor_next_page(self):
  from unittest.mock import patch
  import gdal_stream
  source=ROOT/"workspace"/"多图层测试库.gpkg"
  f=[{"type":"Feature","id":2,"properties":{"name":"A"}},
     {"type":"Feature","id":3,"properties":{"name":"B"}}]
  args=[]
  def query(exe,*a,**kw):
   args.append(a)
   return {"type":"FeatureCollection","features":([{"type":"Feature","id":4,"properties":{"name":"C"}},{"type":"Feature","id":5,"properties":{"name":"D"}}] if "-where" in a else f)}
  with patch.object(gdal_stream,"_layer",return_value=({"name":"Parcels","fidField":"fid"},{})),\
       patch.object(gdal_stream.ogr,"text_json",side_effect=query),\
       patch.object(gdal_stream,"feature_count",return_value=150):
   first=gdal_stream.attributes_page(source,"Parcels",0,50)
   second=gdal_stream.attributes_page(source,"Parcels",1,50,after=3)
   random_page=gdal_stream.attributes_page(source,"Parcels",8,50)
  self.assertNotIn("-sql",args[0])
  self.assertIn("-limit",args[0])
  self.assertTrue(first["cursorSupported"])
  self.assertEqual(first["nextCursor"],3)
  self.assertIn("-where",args[1])
  self.assertIn("fid > 3",args[1])
  self.assertIn("-dialect",args[2])
  self.assertIn("OGRSQL",args[2])
  self.assertEqual(second["page"],1)
  self.assertEqual(random_page["page"],8)

class TestActualOpenFileGDBAttributes(unittest.TestCase):
 def test_dbzd_reads_selected_fids_out_of_source_order(self):
  import gdal_stream
  original=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
  if not original.is_dir():self.skipTest("真实泰州大GDB不可用")
  result=gdal_stream.attributes_by_fids(original,"DBZD",["301","1","99"])
  self.assertEqual([row["id"] for row in result["rows"]],["301","1","99"])
  self.assertEqual(result["missingFids"],[])
  self.assertGreater(len(result["fields"]),9)

 def test_dbzd_direct_last_page_is_read_only_and_preserves_fid(self):
  from pathlib import Path
  import gdal_stream
  original=Path(r"C:\Users\Administrator\Desktop\泰州权籍\202607160002.gdb")
  if not original.is_dir():self.skipTest("真实泰州大GDB不可用")
  first=gdal_stream.attributes_page(original,"DBZD",0,100)
  total=first["count"]
  if total!=378339:self.skipTest("现场DBZD数据条数已变动，需更新验收基准")
  middle=gdal_stream.attributes_page(original,"DBZD",150,100)
  last=gdal_stream.attributes_page(original,"DBZD",(total-1)//100,100)
  self.assertEqual(first["rows"][0]["id"],"1")
  self.assertEqual(middle["rows"][0]["id"],"15001")
  self.assertEqual(len(last["rows"]),39)
  self.assertEqual(last["rows"][0]["id"],"378301")
  self.assertEqual(last["rows"][-1]["id"],"378339")

if __name__=="__main__":
 unittest.main()

