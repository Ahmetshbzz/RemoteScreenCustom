"""Offline probe. Consume binary packets in memory, never save the desktop."""
import struct, subprocess, sys, statistics, time
p = subprocess.Popen(['target/capture','--bench',*sys.argv[1:]],stdout=subprocess.PIPE)
samples=[]
while size:=p.stdout.read(4):
    n,=struct.unpack('>I',size)
    packet=p.stdout.read(n)
    samples.append((*struct.unpack('>5I',packet[:20]),n-20,time.monotonic()))
assert p.wait()==0 and len(samples)>1
seconds=samples[-1][-1]-samples[0][-1]
print('hardware',samples[0][2]&1,'codec','HEVC' if samples[0][2]&2 else 'H264','frames',len(samples),'active seconds',round(seconds,3),'fps',round((len(samples)-1)/seconds,2),'Mbps',round(sum(x[5] for x in samples)*8/seconds/1e6,2),'drops',samples[-1][4])
for i,name in enumerate(['capture','encode']):
    values=sorted(x[i]/1000 for x in samples)
    print(name,'median/p95 ms',statistics.median(values),values[int(.95*len(values))])
