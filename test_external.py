import http.client,json,secrets,threading,unittest
import server
class External(unittest.TestCase):
    def test_external(self):
        domain="desktop.example.test"
        origin="https://"+domain
        password=secrets.token_urlsafe(24)
        instance=server.make_server(password,server.Backend(True),origin)
        thread=threading.Thread(target=instance.serve_forever)
        thread.start()
        def request(method,path,body=None,cookie=None,host=domain,request_origin=origin,proto="https",extra=None):
            headers={"Host":host}
            if request_origin:headers["Origin"]=request_origin
            if proto:headers["X-Forwarded-Proto"]=proto
            if body is not None:headers.update({"Content-Type":"application/json","X-Remote-Intent":"1"})
            if cookie:headers["Cookie"]=cookie
            headers.update(extra or {})
            c=http.client.HTTPConnection("127.0.0.1",server.PORT)
            c.request(method,path,body=json.dumps(body) if body is not None else None,headers=headers)
            r=c.getresponse();result=(r.status,r.getheader("Set-Cookie"),r.read());c.close();return result
        try:
            self.assertEqual(request("GET","/")[0],200)
            self.assertEqual(request("GET","/",host=server.HOST)[0],403)
            self.assertEqual(request("GET","/",proto="http")[0],403)
            self.assertEqual(request("GET","/",proto=None)[0],403)
            self.assertEqual(request("GET","/api/frame")[0],401)
            self.assertEqual(request("POST","/api/login",{"password":password},request_origin="https://evil.test")[0],403)
            status,set_cookie,_=request("POST","/api/login",{"password":password})
            self.assertEqual(status,200)
            for attr in ("__Host-rs_session=","Secure","HttpOnly","SameSite=Strict","Path=/"):self.assertIn(attr,set_cookie)
            cookie=set_cookie.split(";")[0]
            self.assertEqual(request("GET","/api/frame",cookie=cookie)[0],200)
            self.assertEqual(request("GET","/api/frame",cookie=cookie,extra={"Sec-Fetch-Site":"cross-site"})[0],403)
            self.assertEqual(request("POST","/api/input",{"kind":"text","text":"Türkçe"},cookie)[0],200)
            self.assertEqual(request("POST","/api/input",{"kind":"tap","x":.2,"y":.8},cookie,request_origin=None)[0],403)
            self.assertEqual(request("POST","/api/logout",{},cookie)[0],200)
            self.assertEqual(request("GET","/api/frame",cookie=cookie)[0],401)
        finally:instance.shutdown();instance.server_close();thread.join()
    def test_invalid_origin(self):
        for bad in ["http://desktop.example.com","https://desktop.example.com/path","https://a:b@desktop.example.com","https://desktop.example.com:443","https://desktop.example.com?key=x","https://localhost"]:
            with self.assertRaises(ValueError):server.Deployment(bad)
if __name__=="__main__":unittest.main(verbosity=2)
