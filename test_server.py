import http.client,json,secrets,threading,unittest
import server
class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password=secrets.token_urlsafe(24)
        cls.backend=server.Backend(True)
        cls.server=server.make_server(cls.password,cls.backend)
        cls.thread=threading.Thread(target=cls.server.serve_forever)
        cls.thread.start()
    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join()
    def call(self,method,path,body=None,token=None,origin=server.ORIGIN,extra=None):
        headers={"Host":server.HOST}
        if origin is not None:headers["Origin"]=origin
        if body is not None:headers.update({"Content-Type":"application/json","X-Remote-Intent":"1"})
        if token:headers["Cookie"]=token
        headers.update(extra or {})
        conn=http.client.HTTPConnection("127.0.0.1",server.PORT,timeout=4)
        conn.request(method,path,body=json.dumps(body) if body is not None else None,headers=headers)
        res=conn.getresponse(); result=res.status,res.getheader("Set-Cookie"),res.read();conn.close();return result
    def login(self):
        status,cookie,_=self.call("POST","/api/login",{"password":self.password})
        self.assertEqual(status,200)
        self.assertIn("HttpOnly",cookie);self.assertIn("SameSite=Strict",cookie)
        return cookie.split(";")[0]
    def test_asset_and_auth(self):
        self.assertEqual(self.call("GET","/")[0],200)
        self.assertEqual(self.call("GET","/api/frame")[0],401)
        self.assertEqual(self.call("POST","/api/input",{"kind":"tap","x":0,"y":0})[0],401)
        token=self.login()
        self.assertEqual(self.call("GET","/api/frame",token=token)[0],200)
        self.assertEqual(self.call("POST","/api/input",{"kind":"tap","x":.2,"y":.8},token)[0],200)
        self.assertEqual(self.backend.last_input,{"action":"input","kind":"tap","x":.2,"y":.8})
        self.assertEqual(self.call("POST","/api/input",{"kind":"text","text":"Türkçe 😃"},token)[0],200)
        self.assertEqual(self.backend.last_input["text"],"Türkçe 😃")
        self.assertEqual(self.call("POST","/api/input",{"kind":"tap","x":2,"y":.8},token)[0],400)
        self.assertEqual(self.call("POST","/api/input",{"kind":"key","key":"shell"},token)[0],400)
        self.assertEqual(self.call("POST","/api/input",{"kind":"tap","x":0,"y":0},token,origin="https://evil.test")[0],403)
        self.assertEqual(self.call("POST","/api/input",{"kind":"tap","x":0,"y":0},token,origin=None)[0],403)
        self.assertEqual(self.call("GET","/api/frame",token=token,extra={"Host":"evil.test"})[0],403)
        self.assertEqual(self.call("GET","/api/frame",token=token,extra={"Upgrade":"websocket"})[0],403)
        self.assertEqual(self.call("POST","/api/logout",{},token)[0],200)
        self.assertEqual(self.call("GET","/api/frame",token=token)[0],401)
    def test_rate_limit(self):
        for i in range(5):self.assertEqual(self.call("POST","/api/login",{"password":"wrong"})[0],401)
        self.assertEqual(self.call("POST","/api/login",{"password":self.password})[0],429)
if __name__=="__main__":unittest.main(verbosity=2)
