{ inputs, ... }:
{
  nstdl.hosts.macbook-pro = {
    platform = "darwin";
    system = "aarch64-darwin";
    role = "workstation";
    features = [
      "developer"
      "desktop-apps"
      "linux-builder"
      "messaging"
      "podman"
      "qui"
      "battery-charge-limit"
      "remote-access"
      "secrets"
      "sleepless"
      "office-suite"
      "ai-agent-tools"
      "apple-development"
    ];
    systemStateVersion = 7;
    secrets.hostPubkey = "age1pq1t5d8w2t32cyhkuwx8w33fuwz0rs5zw0hqvgw5w2cz4a7dezcspdn93kntpsfj80dpz0cderwt2tju35sxn888sgfyjc3hsfjrhexdglte8cpwgm0kqjuuee9rqktcmw9h888zl96dqmqpvq3a5n8n06zqrpjf308kkgjumy4pjunda2k3j2x39vexlz5pw6nqlr434nmcxqwrxhy9vn8ylz34qzuy6wmzjjwvtg2gff5m72sv62m642qrf3gjs4td29jstzz48phx6lg57xh2ac9cdymawvytsuqdtg9j4s4jkry2asmmekrccd3j3kvsdlawlamfsal7curk3j6lther2scsvgv6u6q4xt5tp4y3dzne22fqjfcrfmwg6uvaxjrnfym9r04ngf8n0qecw7p3sy5wcgr4aljpjtxje5kax6q3dcn93vxftsf0x3gttx8c7m3e2wtdchhz0z6xn7glyjeyege872ske0mgs7xyvmjzduyxztgnlqekr8xfqazjey9w7ggx5z8la6c9whjg837f9dhrxe5skdukg6huljfcjzpjs3kzxgka64fffznahw88sk3ycjcjuctq9zwcyt46uak4f0gqwxyhy9yaf23wxycg3s4gjlgvrlxq68azq57h62g94zxjtalwvukcqd4jqfafxz895j3vjjwxgj7w6528vu3yacfns95j0j7vdh2gp5rzafcgjnjzqcv9ml42ptrwwapkftzutasra2qx5agyfvly256j2sun09q4u5frqtkxmphmj8ytev6uhujlkqcg7d4px6hxacsn3psgm9mzdmg38wls2n329l5pu300vcnpzeqf4eawwu362lq9a3ewgt9svfhhnufccqyqushqqs9xmst5elqfpu6jtxar9sk4qwrked20jht5n74ttjgxer4nv2ea4z3ephqjqervzua69glasjcc5zkr3nqvr07g4m90s0v22q5696mlqv2dja2z7ryqul8zusjyamjxaugg2megcfvsrrv6rqe3m6n8k8r8452ychm2ve2hjeedmdkt89r86naz524mwn96rpgr3nydwfx89jt22nted3nws276a5rkdqy4495kepx2u3lq7nlpevy9fexhqqz89mttps96evygsvhpjue5csmfncqwpzlfds3yygsvkcxez7gketsldl47c5dfvpqtkv9hxzvj7g6u35k3g7pphyvsjhgrrmhsy0jap7xj2yymd3xzdenn7twdzg7j5f4qdth9npgx04vvam3xyphwxxftqv8aae6wujte0vmqd8r8fpghmp275gyfg93eq7x9g2pg9v2dce4rvf33vkpvl2spvcp25xw2zvxzxpyagruprv4g26rd2pd0zarajecq282duu0kqnl745369m7vq6kl47ysd02q2v2dnx4uwnvvh9ry223hxulyqlfy27x0cvg9vqfs2nvx0yjpdcs4dk0aj7r8qp5c2xcnvax8y6a5ah92sscqm2sfmf3sezec2vgyhqnlhq9fxjmnlm3pd62568c7q3hqsg664a5a8zgp4scnn0p5683y8z0cx99p08x82sj2kny7e2y5azdm43fjysvx4spwezd3x4t3caclcjuax6c863skf8p4v9rhj9tpq4gg738scvetyxf8np07cel6gefjayf4vzygc8f3xk3n3vs5pd9ffqu2rn7sv6pukdtn96nxrc205f9cgwtsh64t9put4yjlaa6sccqzl8dn3ufzdgstze5clztt4dnv749w70ua9dcraqpl3uh9ywxq676x80m8d68k7uae2e459hx86dukwjzyzncd986jsemnkwtyxk2sctqcg8256skgyxwvcczvjq0ed8wuru0yx50n2epl3hfgjdpyksaze5v0xyhyht7f50mh46jn4lquw85ckcs9uzaqcd2";
    accounts = {
      primary = "patrick";
      users.patrick.home = {
        enable = true;
        stateVersion = "26.11";
        features = [
          "workstation"
          "developer"
          "system-utilities"
          "desktop-apps"
          "full-stack-developer"
          "developer-extras"
          "syncthing"
          "document-tools"
          "vscode"
          "ai-agent-tools"
          "secret-admin"
        ];
      };
    };
    extraModules = [
      { nixpkgs.overlays = [ inputs.nix-vscode-extensions.overlays.default ]; }
      {
        system.configurationRevision = inputs.self.rev or inputs.self.dirtyRev or null;
        environment.variables.NH_FLAKE = "/etc/nix-darwin";
      }
      {
        home-manager.users.patrick.imports = [
          (inputs.self.outPath + "/home/patrick")
        ];
      }
      (inputs.self.outPath + "/hosts/macbook-pro/linux-builder.nix")
      (inputs.self.outPath + "/hosts/macbook-pro/system.nix")
    ];
  };
}
