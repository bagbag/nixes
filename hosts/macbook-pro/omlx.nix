{ ... }:
{
  homebrew = {
    taps = [
      {
        name = "jundot/omlx";
        clone_target = "https://github.com/jundot/omlx";
      }
    ];
    brews = [
      {
        name = "jundot/omlx/omlx";
        args = [ "with-custom-kernel" ];
      }
    ];
  };
}
