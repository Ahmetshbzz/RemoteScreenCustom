import http.client,json,secrets,threading,unittest
import server
class Fast(unittest.TestCase):
    def test_feature_and_rate(self):
        domain="desktop.example.test"
        origin="https://"+domain
        password=secrets.token_urlsafe(24)
        instance=server.make_server(password,server.Backend(True),origin)
        thread=threading.Thread(target=instance.serve_forever);thread.start()
        def req(method,path,body=None,cookie=None):
            h={"Host":domain,"Origin":origin,"X-Forwarded-Proto":"https"}
            if cookie:h["Cookie"]=cookie
            if body is not None:h.update({"Content-Type":"application/json","X-Remote-Intent":"1"})
            c=http.client.HTTPConnection("127.0.0.1",server.PORT)
            c.request(method,path,body=json.dumps(body) if body is not None else None,headers=h)
            r=c.getresponse();result=(r.status,r.getheader("Set-Cookie"),r.read());c.close();return result
        try:
            self.assertEqual(req("GET","/api/frame")[0],401)
            status,set_cookie,_=req("POST","/api/login",{"password":password})
            self.assertEqual(status,200)
            cookie=set_cookie.split(";")[0]
            status,_,body=req("GET","/api/status",cookie=cookie)
            self.assertEqual(status,200);self.assertEqual(json.loads(body)["maxFrameRate"],24)
            for _ in range(24):self.assertEqual(req("GET","/api/frame",cookie=cookie)[0],200)
            self.assertEqual(req("POST","/api/logout",{},cookie)[0],200)
            self.assertEqual(req("GET","/api/frame",cookie=cookie)[0],401)
        finally:instance.shutdown();instance.server_close();thread.join()
