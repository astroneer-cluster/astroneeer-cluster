# Require distinct canonical IPv4 endpoints on the static game port.
def valid_endpoint:
    type == "string" and (split(":") | length == 2 and .[1] == "8777" and
        (.[0] | split(".") | length == 4
        and all(.[]; test("\\A(0|[1-9][0-9]{0,2})\\z") and tonumber <= 255)
        and (.[0] | tonumber | . > 0 and . < 224)));

def endpoints:
    if ($registry | length) != 1 then error("expected one registry") else $registry[0].servers end
    | if (map(.server_id) | sort) != ["factory", "second"]
         or (map(.endpoint) | unique | length) != 2
         or any(.[]; .endpoint | valid_endpoint | not)
      then error("expected distinct static factory and second IPv4 endpoints on UDP 8777")
      else map({key:.server_id, value:(.endpoint | split(":")[0])}) | from_entries end;

def configure_world($ip):
    [.containers[] | select(.name == "game")] as $games
    | if ($games | length) != 1
         or ($games[0] | has("command") or has("args"))
         or $games[0].ports != [{name:"game", containerPort:8777, protocol:"UDP"}]
         or [.initContainers[].name] != ["initialize-storage","stage-stop"]
      then error("expected the static game on UDP 8777 with image defaults") else . end
    | del(.initContainers[] | select(.name == "stage-stop"))
    | del(.volumes[] | select(.name == "game-stop" or .name == "game-stop-runtime"))
    | (.containers[] | select(.name == "game")) |= (
        .image = $image
        | del(.lifecycle.preStop)
        | if .lifecycle == {} then del(.lifecycle) else . end
        | del(.volumeMounts[] | select(.name == "game-stop" or .name == "game-stop-runtime"))
    )
    | .initContainers += [{
        name:"configure-game", image:$image,
        command:["/usr/local/bin/astro-game-launcher"],
        args:["configure", "--config-dir", "/saved/Config/WindowsServer",
              "--public-ip", $ip, "--public-port", "8777", "--initialize-rcon"],
        securityContext:{
            runAsUser:1000, runAsGroup:1000, runAsNonRoot:true,
            readOnlyRootFilesystem:true, allowPrivilegeEscalation:false,
            capabilities:{drop:["ALL"]}
        },
        volumeMounts:[{name:"saved", mountPath:"/saved", subPath:"world"}]
    }];

endpoints as $ips
| [.[] | select(.kind == "StatefulSet")] as $worlds
| if ($worlds | map(.metadata.name) | sort) != ($ips | keys)
     or any($worlds[]; .spec.replicas != 0 or .metadata.namespace != "astro-servers")
  then error("expected the stopped static pair in astro-servers") else . end
| map(select(.kind != "ConfigMap" or (.metadata.name | startswith("astro-game-stop-") | not)))
| map(if .kind == "StatefulSet" then
          $ips[.metadata.name] as $ip | .spec.template.spec |= configure_world($ip)
      else . end)
| {apiVersion:"v1", kind:"List", items:.}
