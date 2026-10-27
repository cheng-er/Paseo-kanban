E="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
D='D:/CCSwitch/RemoteAgent/jobs/mock-shots/v11'
shot(){ "$E" --headless=new --disable-gpu --user-data-dir="$D/edge-prof" --hide-scrollbars --window-size=$1,1300 --screenshot="$D/shots/$2.png" "file:///$D/v11.html?$3" 2>&1 | grep -o "written.*"; }
shot 760 list-light-desktop "s=list"
shot 760 expanded-light-desktop "s=expanded"
shot 760 list-dark-desktop "s=list&theme=dark"
shot 560 list-light-mobile "s=list&w=390"
