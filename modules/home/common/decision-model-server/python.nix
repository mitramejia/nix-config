{pkgs}:
# Python environment for the D3 decision model server. Callers pass the unstable
# package set: it carries transformers/torch close to the model card's pins,
# which stable lags behind.
pkgs.python3.withPackages (ps:
    with ps; [
      transformers
      torch
      torchvision
      pillow
      opencv-python-headless
      safetensors
      accelerate
    ])
