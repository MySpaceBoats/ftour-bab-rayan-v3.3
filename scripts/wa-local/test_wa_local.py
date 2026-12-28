import os, sqlite3, tempfile, unittest
tmp = tempfile.mkdtemp(); os.environ["WA_LOCAL_DIR"] = tmp
import wa_local as w

class T(unittest.TestCase):
    def test_import_search_exclude(self):
        db = w.store()
        rows = list(w.parse_export("g", "[12/15/26, 9:43:28 PM] - You created\n[12/15/26, 9:46:50\u202fPM] Nayla: Ou est Hind ?\nsuite\n[15/12/2026 21:47:00] Ali: dattes"))
        self.assertEqual([r[1] for r in rows], ["Nayla", "Ali"]); self.assertIn("suite", rows[0][3])
        self.assertEqual((w.add(db, rows), w.add(db, rows)), (2, 0))
        src = os.path.join(tmp, "ChatStorage.sqlite"); s = sqlite3.connect(src)
        s.executescript("CREATE TABLE ZWACHATSESSION(Z_PK,ZPARTNERNAME,ZCONTACTJID);CREATE TABLE ZWAGROUPMEMBER(Z_PK,ZCONTACTNAME,ZMEMBERJID);CREATE TABLE ZWAMESSAGE(ZCHATSESSION,ZGROUPMEMBER,ZISFROMME,ZFROMJID,ZMESSAGEDATE,ZTEXT);INSERT INTO ZWACHATSESSION VALUES(1,'Famille','x');INSERT INTO ZWAMESSAGE VALUES(1,NULL,1,NULL,0,'olives à 5 dhs');"); s.commit(); s.close()
        self.assertEqual(w.load(db, src), 1)
        self.assertEqual(w.search(db, "olives")[0][2], "Moi")
        open(os.path.join(tmp, "exclude.txt"), "w").write("famille\n")
        w.purge(db)
        self.assertEqual(w.search(db, "olives"), []); self.assertEqual(w.load(db, src), 0)
        self.assertEqual(os.stat(tmp).st_mode & 0o777, 0o700)

if __name__ == "__main__": unittest.main()
