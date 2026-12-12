# Mr.Complément — refonte v31 (interface)

La scène 3D, la porte, l'étagère, le panier, les packs, la commande WhatsApp, l'administration et le serveur ne changent pas. Seule l'interface autour de la 3D est refaite. Tout est dans `public/index.html` : un bloc CSS « v31 » à la fin du `<style>` et un petit script avant `</body>`.

## Ce qui change
- Typo : police système d'Apple (SF Pro sur iPhone et Mac), polices système ailleurs. Plus de Georgia ni de capitales espacées.
- Couleurs : rouge #C8102E uniquement pour les actions (Ajouter au panier, Ajouter le pack, Commander), le reste en noir, blanc cassé et gris.
- Barre du haut : Packs et Panier deviennent deux boutons ronds en verre dépoli, avec un compteur rouge sur le panier.
- Fiche produit (téléphone) : une feuille claire en bas (nom, début de la description, quantité, Ajouter au panier). On la tire vers le haut pour la fiche complète (description entière et caractéristiques) et vers le bas pour la réduire.
- Fiche produit (ordinateur) : une carte claire à droite.
- Boutons sur la 3D (précédent, suivant, saveur) et l'aide « Touchez un produit » : verre dépoli.
- Panier et Packs : feuilles claires, champs et choix bordés à 3:1 de contraste minimum, zones de toucher de 44 px.
- Prix : quand un produit n'a pas de prix, rien ne s'affiche (plus de « Prix à définir » ni de « Total : à confirmer »). Dès qu'un prix est saisi dans l'administration, il réapparaît.
- Bande vide en bas sur iPhone : la scène occupe maintenant toute la hauteur de l'écran.

## Revenir en arrière
Supprimer le bloc CSS « v31 » et le script « v31 » de `public/index.html`, ou redéployer la version v30.
