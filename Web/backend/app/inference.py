"""Frozen DINOv3 patch-mean stack. No training, network or pickle at inference."""
from __future__ import annotations

import hashlib
import json
import math
import threading
from pathlib import Path
import numpy as np
from PIL import Image
from .errors import InputQualityError
from .preprocessing import extract_nail, extract_palm, extract_yema

ARTIFACTS = Path(__file__).resolve().parents[1] / 'artifacts'

def source_sha(path):
    """Hash UTF-8 source with canonical LF endings across Windows and Linux."""
    return hashlib.sha256(Path(path).read_text(encoding='utf-8').encode('utf-8')).hexdigest()

def resize_antialias(rgb: np.ndarray, size=256):
    """CPU bilinear antialias; reference comparison allows one uint8 level.

    Pillow and torchvision integer resize can differ by one rounding unit.
    End-to-end score parity must be verified before enabling the deployment.
    """
    resized=Image.fromarray(np.asarray(rgb,dtype=np.uint8)).resize((size,size),Image.Resampling.BILINEAR)
    x=np.asarray(resized,dtype=np.float32).transpose(2,0,1)/255.
    return ((x-np.array([.485,.456,.406],np.float32)[:,None,None])/
            np.array([.229,.224,.225],np.float32)[:,None,None])[None].astype(np.float32)

def sigmoid(x):
    return 1/(1+math.exp(-x)) if x>=0 else math.exp(x)/(1+math.exp(x))

class FusionModel:
    def __init__(self, directory=ARTIFACTS):
        self.directory=Path(directory);self.session=None;self.lock=threading.Lock()
        self.bundle=json.loads((self.directory/'fusion.json').read_text())
        if self.bundle['schema']!='anemia_dino_patchmean_stack_v1' or self.bundle['test_used']:
            raise ValueError('Invalid model contract')
        self.sha=hashlib.sha256((self.directory/'fusion.json').read_bytes()).hexdigest()

    def ready(self):
        if not (self.directory/'dinov3_patchmean.onnx').is_file():return False
        try:
            check=json.loads((self.directory/'deployment_verification.json').read_text())
            manifest=json.loads((self.directory/'encoder_manifest.json').read_text())
            inference_sha=source_sha(__file__)
            prep_sha=source_sha(Path(__file__).with_name('preprocessing.py'))
            return (check.get('passed') is True and check.get('fusion_sha256')==self.sha
                and check.get('encoder_sha256')==manifest['sha256']
                and check.get('source_hash_format')=='utf8_lf'
                and check.get('inference_sha256')==inference_sha and check.get('preprocessing_sha256')==prep_sha)
        except (OSError,ValueError,KeyError):return False

    def load(self):
        if self.session is None:
            import onnxruntime as ort
            path=self.directory/'dinov3_patchmean.onnx'
            manifest=json.loads((self.directory/'encoder_manifest.json').read_text())
            with path.open('rb') as f: digest=hashlib.file_digest(f,'sha256').hexdigest()
            if digest!=manifest['sha256']: raise RuntimeError('Encoder integrity check failed')
            opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1
            opts.enable_cpu_mem_arena=False;opts.enable_mem_pattern=False
            self.session=ort.InferenceSession(str(path),sess_options=opts,providers=['CPUExecutionProvider'])

    def embedding(self, image):
        self.load()
        return self.session.run(['embedding'],{'image':resize_antialias(image)})[0][0]

    def score(self, features):
        scores=[]
        for branch in self.bundle['branches']:
            if not set(branch['columns'])<=set(features): raise ValueError('Feature contract mismatch')
            vals=[branch['impute'][i] if features[c] is None else float(features[c]) for i,c in enumerate(branch['columns'])]
            if not all(math.isfinite(v) for v in vals): raise ValueError('Nonfinite features')
            scores.append(sigmoid(sum(v*w for v,w in zip(vals,branch['coef']))+branch['intercept']))
        meta=self.bundle['meta']
        return sigmoid(sum(v*w for v,w in zip(scores,meta['coef']))+meta['intercept'])

    def predict(self, paths):
        with self.lock:
            nails,nail_image,q_nail=extract_nail(paths['nails'])
            palms,q_palm,frames=extract_palm(paths['palm'],return_frames=True)
            yema,q_yema=extract_yema(paths['fingertip'])
            crop=Image.fromarray(nail_image).crop(tuple(round(v*224) for v in self.bundle['nail_crop']))
            u=self.embedding(np.asarray(crop))
            pal=np.mean([self.embedding(frame) for frame in frames],axis=0)
            features={**nails,**palms,**yema,**{f'unas_emb_{i:04d}':float(v) for i,v in enumerate(u)},**{f'palmas_emb_{i:04d}':float(v) for i,v in enumerate(pal)}}
            score=self.score(features);threshold=self.bundle['threshold']
            return {'status':'completed','model':'DINOv3 local + fusión 111','version':self.bundle['version'],
                'model_sha256':self.sha,'score':score,'threshold':threshold,'rule':'Youden OOF desarrollo',
                'predicted_class':int(score>=threshold),'label':'Señal positiva experimental' if score>=threshold else 'Señal negativa experimental',
                'quality':{'nails':q_nail,'palm':q_palm,'fingertip':q_yema},
                'notice':'Resultado de investigación; no confirma ni descarta anemia. El score no es una probabilidad clínica validada.',
                'hemoglobin':None,'clinical_diagnosis':None}
